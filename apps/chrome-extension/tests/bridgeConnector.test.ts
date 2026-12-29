import { afterEach, beforeEach, expect, it, rs } from '@rstest/core';
import { BridgeConnector } from '../src/utils/bridgeConnector';

const bridge = rs.hoisted(() => ({
  created: rs.fn(),
  connect: rs.fn(),
  destroy: rs.fn(),
}));
rs.mock('@midscene/web/bridge-mode-browser', () => ({
  ExtensionBridgePageBrowserSide: class {
    constructor(...args: unknown[]) {
      bridge.created(...args);
    }
    connect = bridge.connect;
    destroy = bridge.destroy;
  },
}));

beforeEach(() => {
  rs.useFakeTimers();
  rs.clearAllMocks();
});
afterEach(() => {
  rs.useRealTimers();
});

it.each([undefined, 'ws://localhost:9999'])(
  'starts and stops once for endpoint %s',
  async (endpoint) => {
    const status = rs.fn();
    const approve = rs.fn(async () => true);
    const connector = new BridgeConnector(undefined, status, endpoint, approve);
    expect(connector.getStatus()).toBe('closed');
    expect(connector.getServerEndpoint()).toBe(endpoint);
    const starting = connector.connect();
    expect(connector.getStatus()).toBe('listening');
    await connector.connect();
    await starting;
    await connector.connect();
    expect(bridge.created).toHaveBeenCalledWith(
      endpoint,
      expect.any(Function),
      expect.any(Function),
      true,
      approve,
    );
    expect(bridge.connect).toHaveBeenCalledTimes(1);
    await connector.disconnect();
    await connector.disconnect();
    await rs.advanceTimersByTimeAsync(3000);
    expect(bridge.destroy).toHaveBeenCalledTimes(1);
    expect(status.mock.calls.flat()).toEqual([
      'listening',
      'connected',
      'closed',
    ]);
    await connector.connect();
    expect(connector.getStatus()).toBe('connected');
    await connector.disconnect();
    await rs.advanceTimersByTimeAsync(1000);
  },
);

it('retries after denial and reconnects after an unexpected disconnect', async () => {
  bridge.connect.mockRejectedValueOnce(new Error('Connection denied by user'));
  const connector = new BridgeConnector();
  await connector.connect();
  expect(connector.getStatus()).toBe('listening');
  await rs.advanceTimersByTimeAsync(3000);
  expect(connector.getStatus()).toBe('connected');
  bridge.created.mock.calls[1][1]();
  expect(connector.getStatus()).toBe('disconnected');
  await rs.advanceTimersByTimeAsync(1000);
  expect(connector.getStatus()).toBe('connected');
  await connector.disconnect();
  await rs.advanceTimersByTimeAsync(1000);
  expect(bridge.connect).toHaveBeenCalledTimes(3);
});
