import { createOpenAICompatibleEchoTransport } from './transport';
import {
  DEFAULT_ECHO_MAX_CANDIDATES,
  ECHO_CONTROL_TYPES,
  ECHO_SPATIAL_RELATIONS,
  type EchoBbox,
  type EchoControlType,
  type EchoEndpointConfig,
  type EchoImageSize,
  type EchoMatchItem,
  type EchoMatchPayload,
  type EchoMatchRequest,
  type EchoMatchResponse,
  type EchoMatchResult,
  type EchoMatchTransport,
  type EchoPoint,
  type MatchEchoOptions,
} from './types';

const CONTROL_TYPE_SET = new Set<string>(ECHO_CONTROL_TYPES);
const SPATIAL_RELATION_SET = new Set<string>(ECHO_SPATIAL_RELATIONS);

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

function assertValidImageSize(
  size: unknown,
  label: string,
): asserts size is EchoImageSize {
  if (!size || typeof size !== 'object') {
    throw new Error(`Invalid ${label}: expected { width, height }`);
  }
  const { width, height } = size as Record<string, unknown>;
  if (
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    throw new Error(
      `Invalid ${label}: width and height must be positive finite numbers`,
    );
  }
}

export function assertValidPoint(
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

export function validateEchoTargets(
  query: unknown,
  references: unknown = [],
): Pick<EchoMatchPayload, 'query' | 'references'> {
  if (!query || typeof query !== 'object' || Array.isArray(query)) {
    throw new Error('Echo match requires a query object');
  }
  const { bbox, control_type } = query as Record<string, unknown>;
  assertValidBbox(bbox, 'query.bbox');
  assertValidControlType(control_type, 'query.control_type');

  if (!Array.isArray(references)) {
    throw new Error('Echo match references must be an array');
  }
  const anchors = references.map((ref, index) => {
    if (!ref || typeof ref !== 'object' || Array.isArray(ref)) {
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
    return {
      bbox: { ...ref.bbox },
      control_type: ref.control_type,
      target_is: [...ref.target_is],
    };
  });
  return { query: { bbox: { ...bbox }, control_type }, references: anchors };
}

export function validateEchoMatchRequest(
  request: EchoMatchRequest,
): EchoMatchPayload {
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
  const targets = validateEchoTargets(request.query, request.references ?? []);
  const maxCandidates = request.max_candidates ?? DEFAULT_ECHO_MAX_CANDIDATES;
  if (!Number.isSafeInteger(maxCandidates) || maxCandidates <= 0) {
    throw new Error('Echo match max_candidates must be a positive integer');
  }

  return {
    ...targets,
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

export function parseEchoMatchResponse(
  rawContent: string,
  currentImageSize?: EchoImageSize,
): EchoMatchResponse {
  if (currentImageSize !== undefined) {
    assertValidImageSize(currentImageSize, 'currentImageSize');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawContent);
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

  // Never trust server-reported `image_sizes` for bounds validation; only use
  // the caller's authoritative `currentImageSize` when provided.
  const validBounds = currentImageSize;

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

export async function matchEcho(
  request: EchoMatchRequest,
  target: EchoEndpointConfig | EchoMatchTransport,
  options?: MatchEchoOptions,
): Promise<EchoMatchResult> {
  if (options?.currentImageSize !== undefined) {
    assertValidImageSize(options.currentImageSize, 'currentImageSize');
  }
  const transport: EchoMatchTransport =
    typeof target === 'function'
      ? target
      : createOpenAICompatibleEchoTransport(target);
  const payload = validateEchoMatchRequest(request);
  const startedAt = performance.now();

  const { rawContent, usage } = await transport({
    reference_image: request.reference_image,
    current_image: request.current_image,
    payload,
    options,
  });

  const parsed = parseEchoMatchResponse(rawContent, options?.currentImageSize);
  return {
    ...parsed,
    request: payload,
    rawContent,
    usage,
    clientElapsedMs: performance.now() - startedAt,
  };
}
