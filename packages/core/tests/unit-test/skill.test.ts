import { runSkillCLI } from '@/skill/index';
import { describe, expect, it, rs } from '@rstest/core';
import { z } from 'zod';

describe('runSkillCLI', () => {
  it('should be a function', () => {
    expect(typeof runSkillCLI).toBe('function');
  });

  it('should show help and exit when called with --help', async () => {
    const mockDevice = class {
      interfaceType = 'mock';
      async screenshotBase64() {
        return 'data:image/png;base64,abc';
      }
      async size() {
        return { width: 1920, height: 1080 };
      }
      actionSpace() {
        return [];
      }
    };

    const originalArgv = process.argv;
    process.argv = ['node', 'test', '--help'];

    await runSkillCLI({
      DeviceClass: mockDevice as any,
      scriptName: 'test-device',
    });

    process.argv = originalArgv;
  });
});

it('passes parsed CLI args and behavior options to an asynchronous factory', async () => {
  const factory = rs.fn(
    async () =>
      ({ aiAction: rs.fn(async () => 'ok'), destroy: async () => {} }) as any,
  );
  await runSkillCLI({
    scriptName: 'factory-device',
    actionSpaceDevice: { actionSpace: () => [] },
    args: { url: z.string().optional() },
    createAgent: factory,
    argv: [
      'act',
      '--prompt',
      'open settings',
      '--deep-locate',
      '--url',
      'http://device',
      '--wait-after-action',
      '42',
    ],
  });
  expect((await factory.mock.results[0].value).aiAction).toHaveBeenCalledWith(
    'open settings',
    expect.objectContaining({ deepLocate: true }),
  );
  expect(factory).toHaveBeenCalledWith(
    expect.objectContaining({ url: 'http://device', waitAfterAction: 42 }),
    expect.objectContaining({ waitAfterAction: 42 }),
  );
});

it('forwards version and extra commands without creating an Agent', async () => {
  const factory = rs.fn();
  const handler = rs.fn(async () => ({
    content: [{ type: 'text' as const, text: 'extra' }],
  }));
  const options = {
    scriptName: 'factory-device',
    createAgent: factory,
    version: '9.8.7',
  };
  await runSkillCLI({ ...options, argv: ['--version'] });
  await runSkillCLI({
    ...options,
    argv: ['extra'],
    extraCommands: [
      {
        name: 'extra',
        def: { name: 'extra', description: 'extra', schema: {}, handler },
      },
    ],
  });
  expect(handler).toHaveBeenCalledTimes(1);
  expect(factory).not.toHaveBeenCalled();
});

it('lists actions from a borrowed device without destroying it or opening an agent', async () => {
  const destroy = rs.fn();
  const createAgent = rs.fn();
  const device = { actionSpace: () => [], destroy };
  await runSkillCLI({
    scriptName: 'borrowed-device',
    actionSpaceDevice: device,
    createAgent,
    argv: ['--help'],
  });
  expect(destroy).not.toHaveBeenCalled();
  expect(createAgent).not.toHaveBeenCalled();
});
