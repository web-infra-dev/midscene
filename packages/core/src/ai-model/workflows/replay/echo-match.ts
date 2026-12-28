import { getModelRuntime } from '@/ai-model/models';
import { callGenerativeAI } from '@/ai-model/service-caller';
import type { AIUsageInfo } from '@/types';
import type { IModelConfig } from '@midscene/shared/env';

export interface EchoPoint {
  x: number;
  y: number;
}

export interface EchoBbox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface EchoImageSize {
  width: number;
  height: number;
}

export const ECHO_CONTROL_TYPES = [
  'button',
  'text',
  'icon',
  'tab',
  'image',
  'input',
  'textarea',
  'search_bar',
  'select',
  'checkbox',
  'radio',
  'switch',
  'slider',
] as const;

export type EchoControlType = (typeof ECHO_CONTROL_TYPES)[number];

export const ECHO_SPATIAL_RELATIONS = [
  'same_row',
  'same_col',
  'left_of',
  'right_of',
  'above',
  'below',
] as const;

export type EchoSpatialRelation = (typeof ECHO_SPATIAL_RELATIONS)[number];

export interface EchoQueryTarget {
  bbox: EchoBbox;
  control_type: EchoControlType;
}

export interface EchoReferenceAnchor {
  bbox: EchoBbox;
  control_type: EchoControlType;
  target_is: EchoSpatialRelation[];
}

export interface EchoMatchRequest {
  reference_image: string;
  current_image: string;
  query: EchoQueryTarget;
  references?: EchoReferenceAnchor[];
  cache?: boolean;
  max_candidates?: number;
  include_trace?: boolean;
}

export interface EchoMatchPayload {
  query: EchoQueryTarget;
  references: EchoReferenceAnchor[];
  cache: boolean;
  max_candidates: number;
  include_trace: boolean;
}

export interface MatchEchoOptions {
  executionId?: string;
  signal?: AbortSignal;
}

export type EchoMatchStatus = 'MATCH' | 'NOT_FOUND';

export interface EchoMatchItem {
  bbox: EchoBbox;
  point: EchoPoint;
  state_changed: boolean;
  id_score: number;
  state_score: number;
}

export interface EchoMatchImageSizes {
  reference: EchoImageSize;
  current: EchoImageSize;
}

export interface EchoMatchResponse {
  request_id?: string;
  model?: string;
  status: EchoMatchStatus;
  point: EchoPoint | null;
  bbox: EchoBbox | null;
  state_changed?: boolean;
  confidence?: number;
  score_margin?: number;
  control_type?: EchoControlType;
  matches: EchoMatchItem[];
  reference_matches?: EchoMatchItem[][];
  image_sizes?: EchoMatchImageSizes;
  cache_hit?: boolean;
  latency_ms?: number;
  trace?: unknown;
}

export interface EchoMatchResult extends EchoMatchResponse {
  request: EchoMatchPayload;
  rawResponse: string;
  usage?: AIUsageInfo;
  clientElapsedMs: number;
}

const CONTROL_TYPE_SET = new Set<string>(ECHO_CONTROL_TYPES);
const SPATIAL_RELATION_SET = new Set<string>(ECHO_SPATIAL_RELATIONS);
const DEFAULT_ECHO_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_CANDIDATES = 10;

function assertValidBbox(
  bbox: unknown,
  label: string,
): asserts bbox is EchoBbox {
  if (!bbox || typeof bbox !== 'object') {
    throw new Error(`Invalid ${label}: expected { x, y, width, height }`);
  }
  const { x, y, width, height } = bbox as Record<string, unknown>;
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    x < 0 ||
    y < 0 ||
    width <= 0 ||
    height <= 0
  ) {
    throw new Error(
      `Invalid ${label}: x and y must be non-negative finite numbers, width and height must be positive finite numbers`,
    );
  }
}

function assertValidPoint(
  point: unknown,
  label: string,
  bounds?: EchoImageSize,
): asserts point is EchoPoint {
  if (!point || typeof point !== 'object') {
    throw new Error(`Invalid ${label}: expected { x, y }`);
  }
  const { x, y } = point as Record<string, unknown>;
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    x < 0 ||
    y < 0
  ) {
    throw new Error(
      `Invalid ${label}: coordinates must be non-negative finite numbers`,
    );
  }
  if (bounds && (x >= bounds.width || y >= bounds.height)) {
    throw new Error(
      `Invalid ${label}: point (${x}, ${y}) is outside image bounds (${bounds.width}x${bounds.height})`,
    );
  }
}

function assertValidControlType(
  controlType: unknown,
  label: string,
): asserts controlType is EchoControlType {
  if (typeof controlType !== 'string' || !CONTROL_TYPE_SET.has(controlType)) {
    throw new Error(
      `Invalid ${label}: "${String(controlType)}". Expected one of: ${ECHO_CONTROL_TYPES.join(', ')}`,
    );
  }
}

function validateRequest(request: EchoMatchRequest): EchoMatchPayload {
  if (
    typeof request.reference_image !== 'string' ||
    !request.reference_image.trim()
  ) {
    throw new Error('Echo match requires a non-empty reference_image');
  }
  if (
    typeof request.current_image !== 'string' ||
    !request.current_image.trim()
  ) {
    throw new Error('Echo match requires a non-empty current_image');
  }
  if (!request.query || typeof request.query !== 'object') {
    throw new Error('Echo match requires a query object');
  }
  assertValidBbox(request.query.bbox, 'query.bbox');
  assertValidControlType(request.query.control_type, 'query.control_type');

  const references = request.references ?? [];
  if (!Array.isArray(references)) {
    throw new Error('Echo match references must be an array');
  }
  references.forEach((ref, index) => {
    if (!ref || typeof ref !== 'object') {
      throw new Error(`Invalid references[${index}]: expected an object`);
    }
    assertValidBbox(ref.bbox, `references[${index}].bbox`);
    assertValidControlType(
      ref.control_type,
      `references[${index}].control_type`,
    );
    if (!Array.isArray(ref.target_is) || ref.target_is.length === 0) {
      throw new Error(
        `Invalid references[${index}].target_is: expected a non-empty array of spatial relations`,
      );
    }
    for (const relation of ref.target_is) {
      if (typeof relation !== 'string' || !SPATIAL_RELATION_SET.has(relation)) {
        throw new Error(
          `Invalid references[${index}].target_is value "${String(relation)}". Expected one of: ${ECHO_SPATIAL_RELATIONS.join(', ')}`,
        );
      }
    }
  });

  const maxCandidates = request.max_candidates ?? DEFAULT_MAX_CANDIDATES;
  if (!Number.isSafeInteger(maxCandidates) || maxCandidates <= 0) {
    throw new Error('Echo match max_candidates must be a positive integer');
  }

  return {
    query: {
      bbox: { ...request.query.bbox },
      control_type: request.query.control_type,
    },
    references: references.map((ref) => ({
      bbox: { ...ref.bbox },
      control_type: ref.control_type,
      target_is: [...ref.target_is],
    })),
    cache: request.cache ?? true,
    max_candidates: maxCandidates,
    include_trace: request.include_trace ?? false,
  };
}

function validateMatchItem(
  item: unknown,
  label: string,
  bounds?: EchoImageSize,
): EchoMatchItem {
  if (!item || typeof item !== 'object') {
    throw new Error(`Echo returned an invalid ${label}`);
  }
  const record = item as Record<string, unknown>;
  assertValidBbox(record.bbox, `${label}.bbox`);
  assertValidPoint(record.point, `${label}.point`, bounds);
  if (typeof record.state_changed !== 'boolean') {
    throw new Error(`Echo returned invalid ${label}.state_changed`);
  }
  if (
    typeof record.id_score !== 'number' ||
    !Number.isFinite(record.id_score)
  ) {
    throw new Error(`Echo returned invalid ${label}.id_score`);
  }
  if (
    typeof record.state_score !== 'number' ||
    !Number.isFinite(record.state_score)
  ) {
    throw new Error(`Echo returned invalid ${label}.state_score`);
  }
  return item as EchoMatchItem;
}

function parseEchoResponse(rawResponse: string): EchoMatchResponse {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawResponse);
  } catch (error) {
    throw new Error(
      `Echo returned invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Echo response must be a JSON object');
  }
  const result = parsed as Record<string, unknown>;
  if (result.status !== 'MATCH' && result.status !== 'NOT_FOUND') {
    throw new Error(`Invalid Echo status: ${String(result.status)}`);
  }

  const currentBounds =
    result.image_sizes &&
    typeof result.image_sizes === 'object' &&
    (result.image_sizes as Record<string, unknown>).current &&
    typeof (result.image_sizes as Record<string, unknown>).current === 'object'
      ? ((result.image_sizes as Record<string, unknown>)
          .current as EchoImageSize)
      : undefined;

  const validBounds =
    currentBounds &&
    typeof currentBounds.width === 'number' &&
    typeof currentBounds.height === 'number' &&
    Number.isFinite(currentBounds.width) &&
    Number.isFinite(currentBounds.height) &&
    currentBounds.width > 0 &&
    currentBounds.height > 0
      ? currentBounds
      : undefined;

  if (result.matches !== undefined && !Array.isArray(result.matches)) {
    throw new Error('Echo returned invalid matches: expected an array');
  }
  const matches = ((result.matches as unknown[] | undefined) ?? []).map(
    (item, index) => validateMatchItem(item, `matches[${index}]`, validBounds),
  );

  if (result.reference_matches !== undefined) {
    if (!Array.isArray(result.reference_matches)) {
      throw new Error(
        'Echo returned invalid reference_matches: expected an array',
      );
    }
    result.reference_matches.forEach((group, groupIndex) => {
      if (!Array.isArray(group)) {
        throw new Error(
          `Echo returned invalid reference_matches[${groupIndex}]: expected an array`,
        );
      }
      group.forEach((item, itemIndex) => {
        validateMatchItem(
          item,
          `reference_matches[${groupIndex}][${itemIndex}]`,
          validBounds,
        );
      });
    });
  }

  if (result.status === 'NOT_FOUND') {
    return {
      ...(result as unknown as EchoMatchResponse),
      status: 'NOT_FOUND',
      point: null,
      bbox: null,
      matches,
    };
  }

  assertValidPoint(result.point, 'Echo match point', validBounds);
  assertValidBbox(result.bbox, 'Echo match bbox');

  return {
    ...(result as unknown as EchoMatchResponse),
    status: 'MATCH',
    point: result.point,
    bbox: result.bbox,
    matches,
  };
}

export async function _matchEcho(
  config: IModelConfig,
  request: EchoMatchRequest,
  options?: MatchEchoOptions,
): Promise<EchoMatchResult> {
  if (config.authMode && config.authMode !== 'api-key') {
    throw new Error('Echo only supports API key authentication');
  }
  const payload = validateRequest(request);
  const startedAt = performance.now();

  // Keep the two images and the query payload intact, even with extra body fields.
  const { model, messages, ...extraBody } = config.extraBody ?? {};
  const runtime = getModelRuntime({
    ...config,
    protocol: 'openai-chat',
    timeout: config.timeout ?? DEFAULT_ECHO_TIMEOUT_MS,
    extraBody,
    // The OpenAI SDK otherwise falls back to OPENAI_API_KEY on keyless endpoints.
    openaiApiKey: config.openaiApiKey ?? '',
    openaiExtraConfig: {
      ...config.openaiExtraConfig,
      defaultHeaders: {
        ...(!config.openaiApiKey && { Authorization: null }),
        ...(config.openaiExtraConfig?.defaultHeaders as
          | Record<string, string>
          | undefined),
      },
    },
  });

  const { content: rawResponse, usage } = await callGenerativeAI(
    [
      {
        role: 'user',
        content: [
          { type: 'image', url: request.reference_image },
          { type: 'image', url: request.current_image },
          { type: 'text', text: JSON.stringify(payload) },
        ],
      },
    ],
    { ...runtime, executionId: options?.executionId },
    {
      stream: false,
      abortSignal: options?.signal,
    },
  );

  const parsed = parseEchoResponse(rawResponse);
  return {
    ...parsed,
    request: payload,
    rawResponse,
    usage,
    clientElapsedMs: performance.now() - startedAt,
  };
}
