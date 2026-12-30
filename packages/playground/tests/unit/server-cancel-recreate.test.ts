import { describe, expect, it, rs } from '@rstest/core';
import { PlaygroundServer } from '../../src/server';

describe('PlaygroundServer.recreateAgent', () => {
  it('destroys the old agent even when no factory is available', async () => {
    const agent = { destroy: rs.fn() };
    const server = new PlaygroundServer(agent as any);
    await (server as any).recreateAgent();
    expect(agent.destroy).toHaveBeenCalledTimes(1);
    expect(server.getSessionInfo().connected).toBe(false);
  });

  it('allows retry after a factory failure without retaining the destroyed agent', async () => {
    const agent = { destroy: rs.fn() };
    const replacement = { interface: {} };
    const factory = rs
      .fn(async () => replacement as any)
      .mockRejectedValueOnce(new Error('offline'));
    const server = new PlaygroundServer(factory);
    (server as any)._activeConnection.agent = agent;
    await expect((server as any).recreateAgent()).rejects.toThrow('offline');
    expect(server.getSessionInfo().connected).toBe(false);
    await (server as any).recreateAgent();
    expect(agent.destroy).toHaveBeenCalledTimes(1);
    expect((server as any)._activeConnection.agent).toBe(replacement);
    expect(server.getSessionInfo().connected).toBe(true);
  });
});
