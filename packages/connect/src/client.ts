import type { DeviceAction, Size } from '@midscene/core';
import { Agent, type AgentOpt } from '@midscene/core/agent';
import {
  type AbstractInterface,
  type InputPrimitives,
  type MjpegStreamHandle,
  type MjpegStreamOptions,
  defineAction,
  defineActionsFromInputPrimitives,
  inputPrimitivesFromMap,
} from '@midscene/core/device';
import {
  type ConnectInfo,
  DEFAULT_CONNECT_PORT,
  PROTOCOL_VERSION,
} from './device';
import { readPreview } from './preview';
import { primitiveByName } from './primitives';
import { paramsToWire, toZod } from './schema';

export interface ConnectTarget {
  /** Defaults to `MIDSCENE_CONNECT_URL`, then `http://127.0.0.1:5820`. */
  url?: string;
  /** Defaults to `MIDSCENE_CONNECT_TOKEN`. */
  token?: string;
}

export class ConnectError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

export function resolveConnectTarget(target: ConnectTarget = {}) {
  const url = (
    target.url ||
    process.env.MIDSCENE_CONNECT_URL ||
    `http://127.0.0.1:${DEFAULT_CONNECT_PORT}`
  ).replace(/\/+$/, '');
  const token = target.token || process.env.MIDSCENE_CONNECT_TOKEN || undefined;
  return { url, token };
}

/** Thin JSON client for a `midscene-connect serve` endpoint. */
export class ConnectClient {
  readonly url: string;
  private readonly token?: string;

  constructor(target: ConnectTarget = {}) {
    const resolved = resolveConnectTarget(target);
    this.url = resolved.url;
    this.token = resolved.token;
  }

  async request<T = any>(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<T> {
    const apiUrl = `${this.url}/api${path}`;
    let res: Response;
    try {
      res = await fetch(apiUrl, {
        method,
        headers: {
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (error) {
      throw new ConnectError(
        `Cannot reach the device at ${this.url}. Start it with \`midscene-connect serve <device.mjs>\` first. (${error instanceof Error ? error.message : String(error)})`,
      );
    }
    const text = await res.text();
    let data: any;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      throw new ConnectError(
        `Unexpected non-JSON response from ${apiUrl} (HTTP ${res.status})`,
        res.status,
      );
    }
    if (!res.ok)
      throw new ConnectError(
        data?.error ?? `HTTP ${res.status} from ${apiUrl}`,
        res.status,
        data?.code,
      );
    return data as T;
  }

  async preview(signal: AbortSignal): Promise<Response> {
    const response = await fetch(`${this.url}/api/preview`, {
      headers: this.token ? { Authorization: `Bearer ${this.token}` } : {},
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new ConnectError(
        `Preview request failed (HTTP ${response.status})`,
        response.status,
      );
    }
    return response;
  }

  async info(): Promise<ConnectInfo> {
    const info = await this.request<ConnectInfo>('GET', '/info');
    if (info?.protocol !== PROTOCOL_VERSION)
      throw new ConnectError(
        `Unsupported protocol at ${this.url}: expected ${PROTOCOL_VERSION}, got ${JSON.stringify(info?.protocol)}`,
      );
    return info;
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** A Midscene interface whose screen and input live behind the connect protocol. */
export class RemoteDevice implements AbstractInterface {
  readonly interfaceType = 'midscene-connect';
  readonly inputPrimitives: InputPrimitives;
  private readonly actions: DeviceAction[];
  private readonly streams = new Set<MjpegStreamHandle>();
  readonly startMjpegStream?: (
    options: MjpegStreamOptions,
  ) => Promise<MjpegStreamHandle>;

  constructor(
    readonly client: ConnectClient,
    readonly info: ConnectInfo,
  ) {
    if (info.preview)
      this.startMjpegStream = (options) => this.startPreview(options);
    const call = (name: string) => {
      const spec = primitiveByName.get(name);
      if (!spec) throw new ConnectError(`Unknown input primitive "${name}"`);
      return async (...args: any[]) => {
        await client.request(
          'POST',
          `/primitives/${name}`,
          spec.toBody(...args),
        );
      };
    };
    this.inputPrimitives = inputPrimitivesFromMap(
      Object.fromEntries(info.primitives.map((name) => [name, call(name)])),
      { pointerType: info.pointerType },
    );

    const builtIn = defineActionsFromInputPrimitives(this.inputPrimitives, {
      size: () => this.size(),
      sleep,
    });
    const builtInNames = new Set(builtIn.map((a) => a.name));
    const custom = info.actions.map((action) => {
      if (builtInNames.has(action.name))
        throw new ConnectError(
          `Custom action "${action.name}" conflicts with a built-in action; rename it on the device`,
        );
      return defineAction({
        name: action.name,
        description: action.description,
        paramSchema: action.params ? (toZod(action.params) as any) : undefined,
        call: async (param: unknown) => {
          const res = await client.request(
            'POST',
            `/actions/${action.name}`,
            paramsToWire(action.params, param),
          );
          return res.result;
        },
      } as any) as DeviceAction;
    });
    this.actions = [...builtIn, ...custom];
  }

  static async connect(target: ConnectTarget = {}) {
    const client = new ConnectClient(target);
    return new RemoteDevice(client, await client.info());
  }

  describe() {
    return this.info.description
      ? `${this.info.name}: ${this.info.description}`
      : this.info.name;
  }

  async captureScreenshotWithSize(): Promise<{
    screenshot: string;
    size: Size;
  }> {
    const { image, width, height } = await this.client.request<{
      image: string;
      width: number;
      height: number;
    }>('GET', '/screenshot');
    return { screenshot: image, size: { width, height } };
  }

  async screenshotBase64(): Promise<string> {
    const { screenshot } = await this.captureScreenshotWithSize();
    return screenshot;
  }

  async size(): Promise<Size> {
    const { width, height } = await this.client.request<Size>('GET', '/size');
    return { width, height };
  }

  actionSpace() {
    return this.actions;
  }

  private async startPreview(
    options: MjpegStreamOptions,
  ): Promise<MjpegStreamHandle> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    options.signal?.addEventListener('abort', abort, { once: true });
    if (options.signal?.aborted) abort();
    let running: Promise<void> = Promise.resolve();
    const handle: MjpegStreamHandle = {
      stop: async () => {
        abort();
        await running;
      },
    };
    this.streams.add(handle);
    const cleanup = () => {
      options.signal?.removeEventListener('abort', abort);
      this.streams.delete(handle);
    };
    try {
      const response = await this.client.preview(controller.signal);
      running = readPreview(response, options)
        .catch((error) => {
          if (!controller.signal.aborted) options.onError?.(error);
        })
        .finally(cleanup);
      return handle;
    } catch (error) {
      cleanup();
      throw error;
    }
  }

  async destroy() {
    await Promise.all([...this.streams].map((stream) => stream.stop()));
  }
}

export interface AgentOverConnectProtocolOptions extends ConnectTarget {
  agentOptions?: AgentOpt;
}

/**
 * Create an Agent for a device served by `midscene-connect serve`.
 * The device description is added to the aiAct context unless one is given.
 */
export async function agentOverConnectProtocol(
  options: AgentOverConnectProtocolOptions = {},
): Promise<Agent<RemoteDevice>> {
  const device = await RemoteDevice.connect(options);
  const agentOptions = options.agentOptions ?? {};
  const hasContext =
    agentOptions.aiContexts?.act !== undefined ||
    agentOptions.aiContexts?.aiAct !== undefined ||
    agentOptions.aiActContext !== undefined ||
    agentOptions.aiActionContext !== undefined;
  return new Agent(device, {
    ...agentOptions,
    ...(device.info.description && !hasContext
      ? {
          aiContexts: {
            ...agentOptions.aiContexts,
            aiAct: device.info.description,
          },
        }
      : {}),
  });
}
