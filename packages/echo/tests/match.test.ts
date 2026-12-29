import type { IModelConfig } from '@midscene/shared/env';
import { expect, it, rs } from '@rstest/core';
import {
  DEFAULT_ECHO_MAX_CANDIDATES,
  DEFAULT_ECHO_TIMEOUT_MS,
  type EchoMatchRequest,
  buildEchoRuntimeConfig,
  matchEcho,
  parseEchoMatchResponse,
  validateEchoMatchRequest,
} from '../src';

const baseConfig: IModelConfig = {
  intent: 'replay-locate',
  slot: 'replay-locate',
  modelFamily: 'midscene-echo',
  modelDescription: 'midscene-echo mode',
  openaiBaseURL: 'https://echo.invalid/v1',
  modelName: 'midscene-echo-v26.3.ds2.clean',
};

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
          target_is: [
            'invalid_rel' as EchoMatchRequest['references'][number]['target_is'][number],
          ],
        },
      ],
    }),
  ).toThrow('references[0].target_is');
});

it('normalizes runtime config and rejects unsupported authMode', () => {
  const runtime = buildEchoRuntimeConfig({
    ...baseConfig,
    extraBody: { model: 'override', messages: [], custom: 1 },
  });

  expect(runtime.protocol).toBe('openai-chat');
  expect(runtime.timeout).toBe(DEFAULT_ECHO_TIMEOUT_MS);
  expect(runtime.extraBody).toEqual({ custom: 1 });
  expect(runtime.openaiApiKey).toBe('');
  expect(
    (runtime.openaiExtraConfig?.defaultHeaders as Record<string, unknown>)
      ?.Authorization,
  ).toBeNull();

  expect(() =>
    buildEchoRuntimeConfig({ ...baseConfig, authMode: 'siwc' }),
  ).toThrow('Echo only supports API key authentication');
});

it('parses MATCH and NOT_FOUND responses and validates bounds', () => {
  const matched = parseEchoMatchResponse(JSON.stringify(sampleResponse));
  expect(matched.status).toBe('MATCH');
  expect(matched.point).toEqual({ x: 48, y: 318 });

  const missed = parseEchoMatchResponse(
    JSON.stringify({ status: 'NOT_FOUND', point: null, bbox: null }),
  );
  expect(missed.status).toBe('NOT_FOUND');
  expect(missed.point).toBeNull();
  expect(missed.bbox).toBeNull();
  expect(missed.matches).toEqual([]);

  expect(() =>
    parseEchoMatchResponse(
      JSON.stringify({ ...sampleResponse, point: { x: 1080, y: 10 } }),
    ),
  ).toThrow('outside image bounds');
});

it('invokes transport and returns EchoMatchResult', async () => {
  const controller = new AbortController();
  const transport = rs.fn(async () => ({
    rawResponse: JSON.stringify(sampleResponse),
    usage: { total_tokens: 42 },
  }));

  const result = await matchEcho(baseConfig, baseRequest, transport, {
    signal: controller.signal,
  });

  expect(transport).toHaveBeenCalledOnce();
  expect(transport.mock.calls[0][0].options?.signal).toBe(controller.signal);
  expect(result.status).toBe('MATCH');
  expect(result.usage).toEqual({ total_tokens: 42 });
  expect(result.request.references).toEqual(baseRequest.references);
  expect(result.clientElapsedMs).toBeGreaterThanOrEqual(0);
});
