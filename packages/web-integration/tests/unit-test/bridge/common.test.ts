import { getBridgeServerHost } from '@/bridge-mode/common';
import { expect, it } from '@rstest/core';

it('defaults to loopback and gives explicit host precedence over remote access', () => {
  expect(getBridgeServerHost()).toBe('127.0.0.1');
  expect(getBridgeServerHost({ allowRemoteAccess: true })).toBe('0.0.0.0');
  expect(
    getBridgeServerHost({ allowRemoteAccess: true, host: 'localhost' }),
  ).toBe('localhost');
});
