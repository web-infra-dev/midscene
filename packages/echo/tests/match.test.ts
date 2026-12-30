import { expect, it, rs } from '@rstest/core';
import {
  DEFAULT_ECHO_MAX_CANDIDATES,
  type EchoMatchRequest,
  type EchoMatchTransport,
  type EchoSpatialRelation,
  createOpenAICompatibleEchoTransport,
  matchEcho,
  parseEchoMatchResponse,
  validateEchoMatchRequest,
} from '../src';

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

const sampleResponse = {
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

it('validates Echo match request and applies defaults', () => {
  const payload = validateEchoMatchRequest({
    reference_image: baseRequest.reference_image,
    current_image: baseRequest.current_image,
    query: baseRequest.query,
  });

  expect(payload).toEqual({
    query: baseRequest.query,
    references: [],
    cache: true,
    max_candidates: DEFAULT_ECHO_MAX_CANDIDATES,
    include_trace: false,
  });
});

it('rejects invalid request fields', () => {
  expect(() =>
    validateEchoMatchRequest({ ...baseRequest, reference_image: '' }),
  ).toThrow('reference_image');

  expect(() =>
    validateEchoMatchRequest({
      ...baseRequest,
      query: {
        bbox: { x: -1, y: 0, width: 10, height: 10 },
        control_type: 'button',
      },
    }),
  ).toThrow('query.bbox');

  expect(() =>
    validateEchoMatchRequest({
      ...baseRequest,
      references: [
        {
          bbox: { x: 10, y: 10, width: 20, height: 20 },
          control_type: 'text',
          target_is: ['invalid_rel' as EchoSpatialRelation],
        },
      ],
    }),
  ).toThrow('references[0].target_is');
});

it('parses MATCH and NOT_FOUND responses and validates bounds against caller currentImageSize rather than server image_sizes', () => {
  const matched = parseEchoMatchResponse(JSON.stringify(sampleResponse), {
    width: 1080,
    height: 2400,
  });
  expect(matched.status).toBe('MATCH');
  expect(matched.point).toEqual({ x: 48, y: 318 });

  const missed = parseEchoMatchResponse(
    JSON.stringify({ status: 'NOT_FOUND', point: null, bbox: null }),
    { width: 1080, height: 2400 },
  );
  expect(missed.status).toBe('NOT_FOUND');
  expect(missed.point).toBeNull();
  expect(missed.bbox).toBeNull();
  expect(missed.matches).toEqual([]);

  // Rejects out-of-bounds coordinates against caller currentImageSize even when
  // server image_sizes is omitted or falsely claims a larger resolution.
  const { image_sizes: _omitted, ...withoutServerSizes } = sampleResponse;
  expect(() =>
    parseEchoMatchResponse(
      JSON.stringify({ ...withoutServerSizes, point: { x: 1080, y: 10 } }),
      { width: 1080, height: 2400 },
    ),
  ).toThrow('outside image bounds');

  expect(() =>
    parseEchoMatchResponse(
      JSON.stringify({
        ...sampleResponse,
        image_sizes: {
          reference: { width: 5000, height: 5000 },
          current: { width: 5000, height: 5000 },
        },
        point: { x: 1080, y: 10 },
      }),
      { width: 1080, height: 2400 },
    ),
  ).toThrow('outside image bounds');

  expect(() =>
    parseEchoMatchResponse(JSON.stringify(sampleResponse), {
      width: 0,
      height: 100,
    }),
  ).toThrow('Invalid currentImageSize');
});

it('invokes transport and returns EchoMatchResult', async () => {
  const controller = new AbortController();
  const usage = {
    prompt_tokens: 12,
    completion_tokens: 30,
    total_tokens: 42,
    prompt_tokens_details: { cached_tokens: 5, audio_tokens: 1 },
    completion_tokens_details: { reasoning_tokens: 8 },
  };
  const transport = rs.fn<EchoMatchTransport>(async () => ({
    rawContent: JSON.stringify(sampleResponse),
    usage,
  }));

  const result = await matchEcho(baseRequest, transport, {
    signal: controller.signal,
  });

  expect(transport).toHaveBeenCalledOnce();
  expect(transport.mock.calls[0]?.[0].options?.signal).toBe(controller.signal);
  expect(result.status).toBe('MATCH');
  expect(result.usage?.total_tokens).toBe(42);
  expect(result.rawContent).toBe(JSON.stringify(sampleResponse));
  expect(result).not.toHaveProperty('rawResponse');
  expect(result.usage).toBe(usage);
  expect(result.request.references).toEqual(baseRequest.references);
  expect(result.clientElapsedMs).toBeGreaterThanOrEqual(0);
});

it('uses the built-in OpenAI-compatible HTTP transport when given endpoint config', async () => {
  const usage = {
    prompt_tokens: 12,
    completion_tokens: 6,
    total_tokens: 18,
    prompt_tokens_details: { cached_tokens: 4, audio_tokens: 2 },
    completion_tokens_details: {
      reasoning_tokens: 3,
      accepted_prediction_tokens: 1,
      rejected_prediction_tokens: 2,
      audio_tokens: 1,
    },
  };
  const fetchMock = rs.fn(
    async (url: string | URL | Request, init?: RequestInit) => {
      expect(url).toBe('https://echo.invalid/v1/chat/completions');
      expect(init?.method).toBe('POST');
      const headers = init?.headers as Record<string, string>;
      expect(headers['Content-Type']).toBe('application/json');
      expect(headers.Authorization).toBe('Bearer echo-secret');
      const body = JSON.parse(init?.body as string);
      expect(body.model).toBe('midscene-echo-v26.3.ds2.clean');
      expect(body.stream).toBe(false);
      expect(body.messages[0].content).toHaveLength(3);
      expect(body.messages[0].content[0]).toEqual({
        type: 'image_url',
        image_url: { url: baseRequest.reference_image },
      });
      expect(body.messages[0].content[1]).toEqual({
        type: 'image_url',
        image_url: { url: baseRequest.current_image },
      });
      expect(JSON.parse(body.messages[0].content[2].text)).toEqual({
        query: baseRequest.query,
        references: baseRequest.references,
        cache: true,
        max_candidates: 10,
        include_trace: false,
      });

      return Response.json({
        choices: [{ message: { content: JSON.stringify(sampleResponse) } }],
        usage,
      });
    },
  );

  const result = await matchEcho(baseRequest, {
    baseURL: 'https://echo.invalid/v1/',
    model: 'midscene-echo-v26.3.ds2.clean',
    apiKey: 'echo-secret',
    fetch: fetchMock as unknown as typeof fetch,
  });

  expect(fetchMock).toHaveBeenCalledOnce();
  expect(result.status).toBe('MATCH');
  expect(result.point).toEqual({ x: 48, y: 318 });
  expect(result.usage).toEqual(usage);
  expect(result.rawContent).toBe(JSON.stringify(sampleResponse));
  expect(result).not.toHaveProperty('rawResponse');
});

it('keeps usage absent when the HTTP response omits it', async () => {
  const result = await matchEcho(baseRequest, {
    baseURL: 'https://echo.invalid/v1',
    model: 'fixture',
    fetch: (async () =>
      Response.json({
        choices: [{ message: { content: JSON.stringify(sampleResponse) } }],
      })) as typeof fetch,
  });

  expect(result.usage).toBeUndefined();
  expect(result.rawContent).toBe(JSON.stringify(sampleResponse));
});

it('reports HTTP and config errors clearly in the built-in transport', async () => {
  expect(() =>
    createOpenAICompatibleEchoTransport({
      baseURL: '  ',
      model: 'midscene-echo-v26.3.ds2.clean',
    }),
  ).toThrow('baseURL');

  expect(() =>
    createOpenAICompatibleEchoTransport({
      baseURL: 'https://echo.invalid/v1',
      model: '',
    }),
  ).toThrow('model');

  await expect(
    matchEcho(
      baseRequest,
      async () => {
        throw new Error('transport must not be called');
      },
      { currentImageSize: { width: -10, height: 100 } },
    ),
  ).rejects.toThrow('Invalid currentImageSize');

  await expect(
    matchEcho(baseRequest, {
      baseURL: 'https://echo.invalid/v1',
      model: 'midscene-echo-v26.3.ds2.clean',
      fetch: (async () =>
        new Response('upstream error', {
          status: 502,
          statusText: 'Bad Gateway',
        })) as unknown as typeof fetch,
    }),
  ).rejects.toThrow('HTTP 502 Bad Gateway: upstream error');
});
