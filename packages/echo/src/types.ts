/** Usage in the OpenAI Chat Completions format, without Midscene metadata. */
export interface EchoUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  prompt_tokens_details?: {
    audio_tokens?: number;
    cached_tokens?: number;
  };
  completion_tokens_details?: {
    accepted_prediction_tokens?: number;
    audio_tokens?: number;
    reasoning_tokens?: number;
    rejected_prediction_tokens?: number;
  };
}

export const DEFAULT_ECHO_TIMEOUT_MS = 20_000;
export const DEFAULT_ECHO_MAX_CANDIDATES = 10;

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
  signal?: AbortSignal;
  /** Authoritative dimensions of `current_image` for validating returned coordinates. */
  currentImageSize?: EchoImageSize;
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
  /** Unparsed assistant message content, not the full HTTP response. */
  rawContent: string;
  usage?: EchoUsage;
  clientElapsedMs: number;
}

export interface EchoEndpointConfig {
  /** OpenAI-compatible base URL (e.g. `https://echo.example.com/v1`). `/chat/completions` is appended unless already present. */
  baseURL: string;
  /** Echo model / deployment name. */
  model: string;
  /** Optional API key sent as `Authorization: Bearer <apiKey>`. */
  apiKey?: string;
  /** Per-request timeout in milliseconds. Defaults to 20000; set to 0 to disable. */
  timeout?: number;
  /** Optional extra HTTP headers merged into the request. */
  headers?: Record<string, string>;
  /** Optional custom `fetch` implementation. Defaults to `globalThis.fetch`. */
  fetch?: typeof fetch;
}

export interface EchoMatchTransportRequest {
  reference_image: string;
  current_image: string;
  payload: EchoMatchPayload;
  options?: MatchEchoOptions;
}

export interface EchoMatchTransportResponse {
  /** Unparsed assistant message content, not the full HTTP response. */
  rawContent: string;
  usage?: EchoUsage;
}

export type EchoMatchTransport = (
  request: EchoMatchTransportRequest,
) => Promise<EchoMatchTransportResponse>;
