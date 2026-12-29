import {
  type AIUsageInfo,
  DEFAULT_ECHO_TIMEOUT_MS,
  type EchoEndpointConfig,
  type EchoMatchTransport,
} from './types';

function resolveChatCompletionsUrl(baseURL: string): string {
  const trimmed = baseURL.trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new Error('Echo transport requires a non-empty baseURL');
  }
  return trimmed.endsWith('/chat/completions')
    ? trimmed
    : `${trimmed}/chat/completions`;
}

function combineAbortSignals(
  signal: AbortSignal | undefined,
  timeoutMs: number,
): AbortSignal | undefined {
  const timeoutSignal =
    timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined;
  if (signal && timeoutSignal) {
    return AbortSignal.any([signal, timeoutSignal]);
  }
  return signal ?? timeoutSignal;
}

export function createOpenAICompatibleEchoTransport(
  config: EchoEndpointConfig,
): EchoMatchTransport {
  const url = resolveChatCompletionsUrl(config.baseURL);
  const model = config.model?.trim();
  if (!model) {
    throw new Error('Echo transport requires a non-empty model');
  }
  const timeoutMs = config.timeout ?? DEFAULT_ECHO_TIMEOUT_MS;
  if (
    typeof timeoutMs !== 'number' ||
    !Number.isFinite(timeoutMs) ||
    timeoutMs < 0
  ) {
    throw new Error(
      'Echo transport timeout must be a non-negative finite number',
    );
  }

  return async ({ reference_image, current_image, payload, options }) => {
    const fetchImpl = config.fetch ?? globalThis.fetch;
    if (typeof fetchImpl !== 'function') {
      throw new Error(
        'globalThis.fetch is unavailable; provide a custom fetch in EchoEndpointConfig',
      );
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
      ...config.headers,
    };

    const startedAt = performance.now();
    const response = await fetchImpl(url, {
      method: 'POST',
      headers,
      signal: combineAbortSignals(options?.signal, timeoutMs),
      body: JSON.stringify({
        model,
        stream: false,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'image_url', image_url: { url: reference_image } },
              { type: 'image_url', image_url: { url: current_image } },
              { type: 'text', text: JSON.stringify(payload) },
            ],
          },
        ],
      }),
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      const detail = errorText.trim()
        ? `: ${errorText.trim().slice(0, 500)}`
        : '';
      throw new Error(
        `Echo request failed with HTTP ${response.status} ${response.statusText}${detail}`,
      );
    }

    const data = (await response.json()) as {
      id?: string;
      model?: string;
      choices?: Array<{ message?: { content?: unknown } }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
        prompt_tokens_details?: { cached_tokens?: number };
      };
    };
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) {
      throw new Error(
        'Echo chat completions response is missing choices[0].message.content',
      );
    }

    const usage: AIUsageInfo | undefined = data.usage
      ? {
          prompt_tokens: data.usage.prompt_tokens,
          completion_tokens: data.usage.completion_tokens,
          total_tokens: data.usage.total_tokens,
          cached_input: data.usage.prompt_tokens_details?.cached_tokens,
          time_cost: Math.round(performance.now() - startedAt),
          request_kind: 'chat-completion',
          stream: false,
          model_name: model,
          model_description: 'midscene-echo mode',
          response_model_name: data.model,
          intent: 'replay-locate',
          slot: 'replay-locate',
          request_id: data.id,
        }
      : undefined;

    return {
      rawResponse: content,
      usage,
    };
  };
}
