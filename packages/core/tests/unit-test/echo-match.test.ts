import { resolveModelForTaskType } from '@/ai-model/models/model-fallback';
import { matchEcho } from '@/ai-model/workflows/replay/echo-match';
import { ModelConfigManager } from '@midscene/shared/env';
import { afterEach, expect, it, rs } from '@rstest/core';

rs.mock('@midscene/shared/img', () => ({
  constrainBase64ImageToMaxSize: async (image: string) => `${image}-scaled`,
  imageInfoOfBase64: async (image: string) => ({
    width: image.endsWith('-scaled') ? 1000 : 2000,
    height: image.endsWith('-scaled') ? 500 : 1000,
  }),
}));
const config = {
  intent: 'replay',
  slot: 'replay',
  modelFamily: 'echo',
  modelDescription: 'echo mode',
  openaiBaseURL: 'https://echo.invalid/v1/',
  modelName: 'test',
  retryInterval: 1,
} as const;
afterEach(() => {
  rs.unstubAllGlobals();
  rs.unstubAllEnvs();
});

it('rejects Echo for planning at task resolution', () => {
  const models = new ModelConfigManager({
    MIDSCENE_MODEL_NAME: config.modelName,
    MIDSCENE_MODEL_FAMILY: config.modelFamily,
    MIDSCENE_MODEL_BASE_URL: config.openaiBaseURL,
  });
  expect(() => resolveModelForTaskType(models, 'planning', 'planning')).toThrow(
    'The default model cannot perform planning',
  );
});

it('scales reference coordinates and restores current coordinates', async () => {
  const fetchMock = rs.fn(async (_url: unknown, init: RequestInit) => {
    const request = JSON.parse(init.body as string);
    expect(request.messages[0].content[0].image_url.url).toBe(
      'reference-scaled',
    );
    expect(JSON.parse(request.messages[0].content[2].text).ref_point).toEqual({
      x: 200,
      y: 100,
    });
    return Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              status: 'MATCH',
              point: { x: 300, y: 200 },
            }),
          },
        },
      ],
    });
  });
  rs.stubGlobal('fetch', fetchMock);
  const result = await matchEcho(config, 'reference', 'current', {
    x: 400,
    y: 200,
  });
  expect(result.point).toEqual({ x: 600, y: 400 });
  expect(fetchMock.mock.calls[0][0]).toBe(
    'https://echo.invalid/v1/chat/completions',
  );
});

it.each(['NOT_FOUND', 'AMBIGUOUS', 'UNCERTAIN', 'INVALID_REFERENCE'])(
  'preserves %s without a clickable point',
  async (status) => {
    rs.stubGlobal('fetch', async () =>
      Response.json({
        choices: [
          { message: { content: JSON.stringify({ status, point: null }) } },
        ],
      }),
    );
    expect(
      await matchEcho(config, 'reference', 'current', { x: 1, y: 1 }),
    ).toMatchObject({
      status,
      point: null,
      clientElapsedMs: expect.any(Number),
    });
  },
);

it('rejects out-of-bounds match points', async () => {
  rs.stubGlobal('fetch', async () =>
    Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              status: 'MATCH',
              point: { x: 1000, y: 20 },
            }),
          },
        },
      ],
    }),
  );
  await expect(
    matchEcho(config, 'reference', 'current', { x: 1, y: 1 }),
  ).rejects.toThrow('invalid match point');
});

it('preserves HTTP failure instead of treating it as a match', async () => {
  const fetchMock = rs.fn(
    async () => new Response('unavailable', { status: 503 }),
  );
  rs.stubGlobal('fetch', fetchMock);
  await expect(
    matchEcho(config, 'reference', 'current', { x: 1, y: 1 }),
  ).rejects.toThrow('503');
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

// v6 candidates remain diagnostic, including high scoring ambiguous results.
it.each(['MATCH', 'AMBIGUOUS', 'NOT_FOUND'])(
  'restores v6 candidate coordinates without promoting %s',
  async (status) => {
    rs.stubGlobal('fetch', async () =>
      Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                request_id: 'v6-test',
                status,
                point: status === 'MATCH' ? { x: 300, y: 200 } : null,
                candidates: [
                  {
                    rank: 1,
                    point: { x: 300, y: 200 },
                    x: 300,
                    y: 200,
                    score: 0.99,
                  },
                ],
              }),
            },
          },
        ],
      }),
    );
    const result = await matchEcho(config, 'reference', 'current', {
      x: 400,
      y: 200,
    });
    expect(result.request_id).toBe('v6-test');
    expect(result.status).toBe(status);
    expect(result.point).toEqual(
      status === 'MATCH' ? { x: 600, y: 400 } : null,
    );
    expect(result.candidates[0]).toEqual({
      rank: 1,
      point: { x: 600, y: 400 },
      x: 600,
      y: 400,
      score: 0.99,
    });
  },
);

it.each([
  ['NO_MATCH', 'NOT_FOUND'],
  ['UNRECOGNIZABLE_REF', 'INVALID_REFERENCE'],
])(
  'normalizes cloud refusal %s without promoting candidate coordinates',
  async (rawStatus, status) => {
    const fetchMock = rs.fn(async (_url: unknown, init: RequestInit) => {
      expect(new Headers(init.headers).get('authorization')).toBe(
        'Bearer fixture-key',
      );
      return Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                status: rawStatus,
                point: { x: 300, y: 200 },
                candidates: [{ point: { x: 300, y: 200 }, score: 0.99 }],
              }),
            },
          },
        ],
      });
    });
    rs.stubGlobal('fetch', fetchMock);
    const result = await matchEcho(
      { ...config, openaiApiKey: 'fixture-key' },
      'reference',
      'current',
      { x: 1, y: 1 },
    );
    expect(result).toMatchObject({ status, rawStatus, point: null });
    expect(result.candidates[0].point).toEqual({ x: 600, y: 400 });
  },
);

it.each(['MATCH', 'NOT_FOUND'])(
  'measures full local waiting through response parsing for %s',
  async (status) => {
    const clock = { value: 100 };
    rs.stubGlobal('performance', { now: () => clock.value });
    rs.stubGlobal('fetch', async () => {
      clock.value = 125;
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'Content-Type': 'application/json' }),
        json: async () => {
          clock.value = 180;
          return {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    status,
                    point: { x: 20, y: 30 },
                    latency_ms: 10,
                  }),
                },
              },
            ],
          };
        },
      };
    });
    const result = await matchEcho(config, 'reference', 'current', {
      x: 1,
      y: 1,
    });
    expect(result.clientElapsedMs).toBe(80);
    expect(result.latency_ms).toBe(10);
  },
);

it('retries a network failure once and preserves the refusal', async () => {
  const fetchMock = rs
    .fn()
    .mockRejectedValueOnce(new TypeError('offline'))
    .mockResolvedValueOnce(
      Response.json({
        choices: [{ message: { content: '{"status":"NOT_FOUND"}' } }],
      }),
    );
  rs.stubGlobal('fetch', fetchMock);
  const output = await matchEcho(config, 'reference', 'current', {
    x: 1,
    y: 1,
  });
  expect(output.status).toBe('NOT_FOUND');
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
it('respects cancellation during retry delay', async () => {
  const controller = new AbortController();
  const fetchMock = rs.fn(async () => {
    setTimeout(() => controller.abort(new Error('cancelled')), 10);
    throw new TypeError('offline');
  });
  rs.stubGlobal('fetch', fetchMock);
  await expect(
    matchEcho(
      { ...config, retryInterval: 2000 },
      'reference',
      'current',
      { x: 1, y: 1 },
      { executionId: 'replay-cancel', signal: controller.signal },
    ),
  ).rejects.toThrow('cancelled');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('honors the Replay timeout and zero retry budget', async () => {
  const fetchMock = rs.fn(
    (_url: string, init: RequestInit) =>
      new Promise<Response>((_, reject) => {
        const signal = init.signal!;
        signal.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        });
      }),
  );
  rs.stubGlobal('fetch', fetchMock);
  await expect(
    matchEcho(
      { ...config, timeout: 10, retryCount: 0 },
      'reference',
      'current',
      { x: 1, y: 1 },
    ),
  ).rejects.toThrow('timeout after 10ms');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('keeps chat generation settings out of Echo requests and preserves explicit extensions', async () => {
  rs.stubEnv('OPENAI_API_KEY', 'unrelated-key');
  const fetchMock = rs.fn(async (_url: string, _init: RequestInit) =>
    Response.json({
      choices: [{ message: { content: '{"status":"NOT_FOUND"}' } }],
    }),
  );
  rs.stubGlobal('fetch', fetchMock);
  await matchEcho(
    {
      ...config,
      protocol: 'openai-responses',
      streamMode: 'stream',
      temperature: 0.7,
      reasoningEnabled: true,
      extraBody: { custom: 1, model: 'override', stream: true },
      openaiExtraConfig: { defaultHeaders: { 'X-Test': 'test' } },
    },
    'reference',
    'current',
    { x: 1, y: 1 },
    { executionId: 'replay-execution' },
  );
  const init = fetchMock.mock.calls[0][1];
  const body = JSON.parse(init.body as string);
  expect(body).toMatchObject({ custom: 1, model: 'test', stream: false });
  expect(body).not.toHaveProperty('temperature');
  expect(body).not.toHaveProperty('reasoningEnabled');
  const headers = new Headers(init.headers);
  expect(headers.get('X-Test')).toBe('test');
  expect(headers.has('Authorization')).toBe(false);
  expect(headers.get('x-midscene-execution-id')).toBe('replay-execution');
  expect(fetchMock.mock.calls[0][0]).toBe(
    'https://echo.invalid/v1/chat/completions',
  );
});
