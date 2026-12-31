import { resolveModelForTaskType } from '@/ai-model/models/model-fallback';
import {
  type EchoMatchRequest,
  _matchEcho,
} from '@/ai-model/workflows/replay/echo-match';
import { type IModelConfig, ModelConfigManager } from '@midscene/shared/env';
import { afterEach, expect, it, rs } from '@rstest/core';

const config = {
  intent: 'replay-locate',
  slot: 'replay-locate',
  modelFamily: 'midscene-echo',
  modelDescription: 'midscene-echo mode',
  openaiBaseURL: 'https://echo.invalid/v1',
  modelName: 'midscene-echo-v26.3.ds2.clean',
  retryInterval: 1,
} satisfies IModelConfig;

const baseRequest: EchoMatchRequest = {
  reference_image: 'data:image/png;base64,cmVm',
  current_image: 'data:image/png;base64,Y3Vy',
  query: {
    bbox: { x: 40, y: 212, width: 16, height: 16 },
    control_type: 'checkbox',
  },
  references: [
    {
      bbox: { x: 64, y: 208, width: 96, height: 24 },
      control_type: 'text',
      target_is: ['same_row', 'left_of'],
    },
  ],
};

const sampleMatchResponse = {
  request_id: 'echo-match-8b3d1e4a92c04f',
  model: 'midscene-echo-v26.3.ds2.clean',
  status: 'MATCH',
  point: { x: 48, y: 318 },
  bbox: { x: 40, y: 310, width: 16, height: 16 },
  state_changed: true,
  confidence: 0.9642,
  score_margin: 0.9642,
  control_type: 'checkbox',
  matches: [
    {
      bbox: { x: 40, y: 310, width: 16, height: 16 },
      point: { x: 48, y: 318 },
      state_changed: true,
      id_score: 0.9642,
      state_score: 0.9815,
    },
  ],
  reference_matches: [
    [
      {
        bbox: { x: 64, y: 306, width: 96, height: 24 },
        point: { x: 112, y: 318 },
        state_changed: false,
        id_score: 0.9981,
        state_score: 0.0104,
      },
    ],
  ],
  image_sizes: {
    reference: { width: 1080, height: 2400 },
    current: { width: 1080, height: 2400 },
  },
  cache_hit: false,
  latency_ms: 142.5,
};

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

it('sends raw images and Echo payload via OpenAI chat completions and parses MATCH response', async () => {
  const usage = {
    prompt_tokens: 10,
    completion_tokens: 20,
    total_tokens: 30,
    prompt_tokens_details: { cached_tokens: 4 },
    completion_tokens_details: { reasoning_tokens: 8 },
  };
  const fetchMock = rs.fn(async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(init.body as string);
    expect(body.model).toBe('midscene-echo-v26.3.ds2.clean');
    expect(body.messages).toHaveLength(1);
    const content = body.messages[0].content;
    expect(content).toHaveLength(3);
    expect(content[0]).toMatchObject({
      type: 'image_url',
      image_url: { url: baseRequest.reference_image },
    });
    expect(content[1]).toMatchObject({
      type: 'image_url',
      image_url: { url: baseRequest.current_image },
    });
    expect(JSON.parse(content[2].text)).toEqual({
      query: baseRequest.query,
      references: baseRequest.references,
      cache: true,
      max_candidates: 10,
      include_trace: false,
    });
    const headers = new Headers(init.headers);
    expect(headers.get('authorization')).toBeNull();

    return Response.json({
      id: 'chatcmpl-1',
      choices: [
        {
          message: {
            content: JSON.stringify(sampleMatchResponse),
          },
        },
      ],
      usage,
    });
  });
  rs.stubGlobal('fetch', fetchMock);

  const result = await _matchEcho(config, baseRequest, {
    executionId: 'exec-1',
  });

  expect(fetchMock.mock.calls[0][0]).toBe(
    'https://echo.invalid/v1/chat/completions',
  );
  expect(result).toMatchObject({
    ...sampleMatchResponse,
    request: {
      query: baseRequest.query,
      references: baseRequest.references,
      cache: true,
      max_candidates: 10,
      include_trace: false,
    },
    rawContent: JSON.stringify(sampleMatchResponse),
    clientElapsedMs: expect.any(Number),
  });
  expect(result.usage).toEqual(usage);
  expect(result).not.toHaveProperty('rawResponse');
});

it('handles NOT_FOUND responses with null point and bbox', async () => {
  rs.stubGlobal('fetch', async () =>
    Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              request_id: 'echo-match-miss',
              model: 'midscene-echo-v26.3.ds2.clean',
              status: 'NOT_FOUND',
              point: null,
              bbox: null,
              matches: [],
              reference_matches: [[]],
              cache_hit: true,
              latency_ms: 42.1,
            }),
          },
        },
      ],
    }),
  );

  const result = await _matchEcho(config, {
    reference_image: baseRequest.reference_image,
    current_image: baseRequest.current_image,
    query: baseRequest.query,
    cache: false,
    max_candidates: 5,
    include_trace: true,
  });

  expect(result.status).toBe('NOT_FOUND');
  expect(result.point).toBeNull();
  expect(result.bbox).toBeNull();
  expect(result.matches).toEqual([]);
  expect(result.request).toEqual({
    query: baseRequest.query,
    references: [],
    cache: false,
    max_candidates: 5,
    include_trace: true,
  });
});

it('forwards Authorization header when apiKey is set and strips model/messages from extraBody', async () => {
  const fetchMock = rs.fn(async (_url: unknown, init: RequestInit) => {
    const headers = new Headers(init.headers);
    expect(headers.get('authorization')).toBe('Bearer secret-key');
    const body = JSON.parse(init.body as string);
    expect(body.model).toBe('midscene-echo-v26.3.ds2.clean');
    expect(body.custom_flag).toBe('on');
    expect(body.messages).toHaveLength(1);
    return Response.json({
      choices: [{ message: { content: JSON.stringify(sampleMatchResponse) } }],
    });
  });
  rs.stubGlobal('fetch', fetchMock);

  await _matchEcho(
    {
      ...config,
      openaiApiKey: 'secret-key',
      extraBody: {
        model: 'should-be-stripped',
        messages: [],
        custom_flag: 'on',
      },
    },
    baseRequest,
  );

  expect(fetchMock).toHaveBeenCalledOnce();
});

it('rejects non-api-key authMode', async () => {
  await expect(
    _matchEcho({ ...config, authMode: 'siwc' }, baseRequest),
  ).rejects.toThrow('Echo only supports API key authentication');
});

it('validates request fields before calling the model', async () => {
  await expect(
    _matchEcho(config, { ...baseRequest, reference_image: '   ' }),
  ).rejects.toThrow('reference_image');

  await expect(
    _matchEcho(config, {
      ...baseRequest,
      query: {
        bbox: { x: 0, y: 0, width: 0, height: 10 },
        control_type: 'button',
      },
    }),
  ).rejects.toThrow('query.bbox');

  await expect(
    _matchEcho(config, {
      ...baseRequest,
      query: {
        bbox: { x: 10, y: 10, width: 20, height: 20 },
        control_type: 'unknown' as EchoMatchRequest['query']['control_type'],
      },
    }),
  ).rejects.toThrow('query.control_type');

  await expect(
    _matchEcho(config, {
      ...baseRequest,
      references: [
        {
          bbox: { x: 10, y: 10, width: 20, height: 20 },
          control_type: 'text',
          target_is: [],
        },
      ],
    }),
  ).rejects.toThrow('references[0].target_is');

  await expect(
    _matchEcho(config, { ...baseRequest, max_candidates: 0 }),
  ).rejects.toThrow('max_candidates');
});

it('rejects invalid Echo status and out-of-bounds match points', async () => {
  rs.stubGlobal('fetch', async () =>
    Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({ status: 'AMBIGUOUS', matches: [] }),
          },
        },
      ],
    }),
  );
  await expect(_matchEcho(config, baseRequest)).rejects.toThrow(
    'Invalid Echo status: AMBIGUOUS',
  );

  rs.stubGlobal('fetch', async () =>
    Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              ...sampleMatchResponse,
              image_sizes: {
                reference: { width: 4000, height: 4000 },
                current: { width: 4000, height: 4000 },
              },
              point: { x: 1080, y: 20 },
            }),
          },
        },
      ],
    }),
  );
  await expect(
    _matchEcho(config, baseRequest, {
      currentImageSize: { width: 1080, height: 2400 },
    }),
  ).rejects.toThrow('outside image bounds');
});
