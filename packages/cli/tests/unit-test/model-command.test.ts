import {
  type IModelConfig,
  type TIntent,
  globalModelConfigManager,
} from '@midscene/shared/env';
import { describe, expect, it, rs } from '@rstest/core';
import { main as runBenchmarkCommand } from '../../src/benchmark-grounding';
import { loadDotenvConfig } from '../../src/dotenv-loader';
import {
  buildModelVerifyCurlCommands,
  runModelCommand,
} from '../../src/model-command';
import { runSiwcCommand } from '../../src/siwc-command';

rs.mock('../../src/benchmark-grounding', () => ({
  main: rs.fn(),
}));

rs.mock('../../src/dotenv-loader', () => ({
  loadDotenvConfig: rs.fn(),
}));

rs.mock('../../src/siwc-command', () => ({ runSiwcCommand: rs.fn() }));

rs.spyOn(globalModelConfigManager, 'getModelConfig');

function createModelConfig(
  overrides: Partial<IModelConfig> = {},
): IModelConfig {
  return {
    modelName: 'gpt-4o',
    modelFamily: 'gpt-5',
    openaiBaseURL: 'https://api.example.com/v1',
    openaiApiKey: 'sk-test',
    intent: 'default',
    slot: 'default',
    ...overrides,
  } as IModelConfig;
}

function createIO() {
  return {
    stdout: rs.fn(),
    stderr: rs.fn(),
  };
}

describe('model command', () => {
  it('includes SIWC and grounding benchmark subcommands in model command help', async () => {
    const io = createIO();
    expect(await runModelCommand(['model', '--help'], {}, io)).toBe(0);
    expect(io.stdout).toHaveBeenCalledWith(
      expect.stringContaining('midscene model siwc <login|refresh> [options]'),
    );
    expect(io.stdout).toHaveBeenCalledWith(
      expect.stringContaining(
        'midscene model benchmark-grounding <prepare|viewer|run|report|merge> [options]',
      ),
    );
  });

  it('routes benchmark arguments directly without loading model dotenv or configuration', async () => {
    rs.mocked(loadDotenvConfig).mockClear();
    const io = createIO();
    const loadDotenv = rs.fn();
    const getModelConfig = rs.fn();
    const args = ['run', '--names', 'MOBILE-v1-001', '--concurrency', '4'];
    rs.mocked(runBenchmarkCommand).mockResolvedValueOnce(0);
    expect(
      await runModelCommand(
        ['model', 'benchmark-grounding', ...args],
        { loadDotenv, getModelConfig },
        io,
      ),
    ).toBe(0);
    expect(runBenchmarkCommand).toHaveBeenLastCalledWith(args);
    expect(loadDotenvConfig).not.toHaveBeenCalled();
    expect(loadDotenv).not.toHaveBeenCalled();
    expect(getModelConfig).not.toHaveBeenCalled();
    expect(io.stdout).not.toHaveBeenCalled();
    expect(io.stderr).not.toHaveBeenCalled();
  });

  it('preserves benchmark help, failure and viewer keepalive return values', async () => {
    for (const [args, result] of [
      [['--help'], 0],
      [['prepare'], 1],
      [['viewer', '--no-open'], undefined],
    ] as const) {
      rs.mocked(runBenchmarkCommand).mockResolvedValueOnce(result);
      expect(
        await runModelCommand(['model', 'benchmark-grounding', ...args]),
      ).toBe(result);
      expect(runBenchmarkCommand).toHaveBeenLastCalledWith([...args]);
    }
  });

  it('routes siwc options and output without loading model configuration', async () => {
    const io = createIO();
    const loadDotenv = rs.fn();
    const getModelConfig = rs.fn();
    rs.mocked(runSiwcCommand).mockResolvedValueOnce(0);
    expect(
      await runModelCommand(
        ['model', 'siwc', 'login', '--no-open', '--port', '1455'],
        { loadDotenv, getModelConfig },
        io,
      ),
    ).toBe(0);
    expect(runSiwcCommand).toHaveBeenCalledWith(
      ['login', '--no-open', '--port', '1455'],
      io,
    );
    expect(loadDotenvConfig).toHaveBeenCalledWith({
      dotenvOverride: false,
      dotenvDebug: false,
    });
    expect(loadDotenv).not.toHaveBeenCalled();
    expect(getModelConfig).not.toHaveBeenCalled();
  });

  it('loads dotenv for SIWC refresh without requiring model configuration', async () => {
    const io = createIO();
    rs.mocked(loadDotenvConfig).mockClear();
    rs.mocked(runSiwcCommand).mockResolvedValueOnce(0);
    expect(await runModelCommand(['model', 'siwc', 'refresh'], {}, io)).toBe(0);
    expect(loadDotenvConfig).toHaveBeenCalledWith({
      dotenvOverride: false,
      dotenvDebug: false,
    });
    expect(runSiwcCommand).toHaveBeenCalledWith(['refresh'], io);
  });

  it('deduplicates curl commands by base URL, API key, and model name', () => {
    const commands = buildModelVerifyCurlCommands([
      {
        intent: 'default',
        modelConfig: createModelConfig({ intent: 'default' }),
      },
      {
        intent: 'planning',
        modelConfig: createModelConfig({ intent: 'planning' }),
      },
      {
        intent: 'insight',
        modelConfig: createModelConfig({
          intent: 'insight',
          modelName: 'gpt-4o-mini',
        }),
      },
    ]);

    expect(commands).toHaveLength(2);
    expect(commands[0].intents).toEqual(['default', 'planning']);
    expect(commands[0].curl).toContain(
      "curl -X POST 'https://api.example.com/v1/chat/completions'",
    );
    expect(commands[0].curl).toContain("-H 'Authorization: Bearer sk-test'");
    expect(commands[0].curl).toContain('"model": "gpt-4o"');
    expect(commands[0].curl).toContain('"content": "What is 1+1?"');
    expect(commands[0].curl).not.toContain('max_tokens');
    expect(commands[1].intents).toEqual(['insight']);
    expect(commands[1].curl).toContain('"model": "gpt-4o-mini"');
  });

  it('marks curl commands that use the OpenAI SDK default base URL', () => {
    const commands = buildModelVerifyCurlCommands([
      {
        intent: 'default',
        modelConfig: createModelConfig({
          openaiBaseURL: undefined,
        }),
      },
    ]);

    expect(commands).toHaveLength(1);
    expect(commands[0].usesDefaultBaseURL).toBe(true);
    expect(commands[0].curl).toContain(
      "curl -X POST 'https://api.openai.com/v1/chat/completions'",
    );
  });

  it('runs model verify with model configs', async () => {
    const io = createIO();
    const loadDotenv = rs.fn();
    const configs: Record<TIntent, IModelConfig> = {
      'replay-locate': createModelConfig({
        intent: 'replay-locate',
        slot: 'replay-locate',
        modelFamily: 'midscene-echo',
      }),
      default: createModelConfig({ intent: 'default', slot: 'default' }),
      locate: createModelConfig({ intent: 'locate', slot: 'default' }),
      planning: createModelConfig({ intent: 'planning', slot: 'planning' }),
      insight: createModelConfig({ intent: 'insight', slot: 'insight' }),
    };
    const getModelConfig = rs.fn((intent: TIntent) => configs[intent]);
    const verifyModel = rs
      .fn()
      .mockResolvedValue({ checks: [], requestCount: 0, passed: true });

    const exitCode = await runModelCommand(
      ['model', 'verify'],
      {
        loadDotenv,
        getModelConfig,
        verifyModel,
      },
      io,
    );

    expect(exitCode).toBe(0);
    expect(loadDotenv).toHaveBeenCalledOnce();
    expect(verifyModel).toHaveBeenCalledWith({
      defaultModelConfig: configs.default,
      locateModelConfig: configs.locate,
      planningModelConfig: configs.planning,
      insightModelConfig: configs.insight,
    });
    expect(io.stdout).toHaveBeenCalledWith(
      'Model verify started. This usually completes within 30 seconds.',
    );
    expect(io.stdout).toHaveBeenCalledWith('');
    expect(io.stdout).toHaveBeenCalledWith('✅ Model verify passed.');
    expect(rs.mocked(io.stdout).mock.invocationCallOrder[0]).toBeLessThan(
      loadDotenv.mock.invocationCallOrder[0],
    );
  });

  it('loads dotenv with override enabled for model verify', async () => {
    const io = createIO();
    const defaultConfig = createModelConfig({
      intent: 'default',
      slot: 'default',
    });
    const planningConfig = createModelConfig({
      intent: 'planning',
      slot: 'planning',
    });
    const insightConfig = createModelConfig({
      intent: 'insight',
      slot: 'insight',
    });
    const getModelConfig = rs.mocked(globalModelConfigManager.getModelConfig);
    getModelConfig.mockImplementation((intent: TIntent) => {
      const configs: Record<TIntent, IModelConfig> = {
        'replay-locate': createModelConfig({
          intent: 'replay-locate',
          slot: 'replay-locate',
          modelFamily: 'midscene-echo',
        }),
        default: defaultConfig,
        locate: { ...defaultConfig, intent: 'locate' },
        planning: planningConfig,
        insight: insightConfig,
      };
      return configs[intent];
    });

    const exitCode = await runModelCommand(
      ['model', 'verify'],
      {
        verifyModel: rs
          .fn()
          .mockResolvedValue({ checks: [], requestCount: 0, passed: true }),
      },
      io,
    );

    expect(exitCode).toBe(0);
    expect(loadDotenvConfig).toHaveBeenCalledWith({
      dotenvDebug: true,
      dotenvOverride: true,
      log: io.stdout,
    });
  });

  it('prints failure details and generated curl commands when model verify fails', async () => {
    const io = createIO();
    const configs: Record<TIntent, IModelConfig> = {
      'replay-locate': createModelConfig({
        intent: 'replay-locate',
        slot: 'replay-locate',
        modelFamily: 'midscene-echo',
      }),
      default: createModelConfig({
        intent: 'default',
        slot: 'default',
        openaiBaseURL: 'https://api.example.com/v1',
        openaiApiKey: 'sk-default',
        modelName: 'gpt-4o',
      }),
      locate: createModelConfig({
        intent: 'locate',
        slot: 'locate',
        modelName: 'locator',
        openaiBaseURL: 'https://locate.example/v1',
        openaiApiKey: 'locate-key',
      }),
      planning: createModelConfig({
        intent: 'planning',
        slot: 'planning',
        openaiBaseURL: 'https://api.example.com/v1',
        openaiApiKey: 'sk-default',
        modelName: 'gpt-4o',
      }),
      insight: createModelConfig({
        intent: 'insight',
        slot: 'insight',
        openaiBaseURL: 'https://ark.example.com/api/v3',
        openaiApiKey: 'ark-key',
        modelName: 'ep-vision',
      }),
    };

    const exitCode = await runModelCommand(
      ['model', 'verify'],
      {
        loadDotenv: rs.fn(),
        getModelConfig: rs.fn((intent: TIntent) => configs[intent]),
        verifyModel: rs.fn().mockResolvedValue({
          checks: [],
          requestCount: 0,
          passed: false,
          message: '[Vision check - ep-vision (insight)]: 404 Not Found',
        }),
      },
      io,
    );

    expect(exitCode).toBe(1);
    const output = rs.mocked(io.stderr).mock.calls[0][0];
    expect(output).toContain('────────────────────────────────────────');
    expect(output).toContain('❌ Model verify failed with messages:');
    expect(output).toContain(
      '[Vision check - ep-vision (insight)]: 404 Not Found',
    );
    expect(output).toContain(
      'Generated curl requests for basic API connectivity:',
    );
    expect(output).toContain(
      'If the error is a basic connectivity issue, use these requests to test the base URL, API key, and model name directly.',
    );
    expect(output).toContain('These commands contain your API key.');
    expect(output).toContain('# default, planning');
    expect(output).toContain('# insight');
    expect(output).toContain('sk-default');
    expect(output).toContain('ark-key');
    expect(output).toContain('https://locate.example/v1/chat/completions');
    expect(output.match(/curl -X POST/g)).toHaveLength(3);
  });

  it('explains when a generated curl command uses the default base URL', async () => {
    const io = createIO();
    const configs: Record<TIntent, IModelConfig> = {
      'replay-locate': createModelConfig({
        intent: 'replay-locate',
        slot: 'replay-locate',
        modelFamily: 'midscene-echo',
      }),
      default: createModelConfig({
        intent: 'default',
        slot: 'default',
        openaiBaseURL: undefined,
      }),
      locate: createModelConfig({
        intent: 'locate',
        slot: 'locate',
        modelName: 'locator',
        openaiBaseURL: 'https://locate.example/v1',
        openaiApiKey: 'locate-key',
      }),
      planning: createModelConfig({
        intent: 'planning',
        slot: 'planning',
        openaiBaseURL: 'https://api.example.com/v1',
      }),
      insight: createModelConfig({
        intent: 'insight',
        slot: 'insight',
        openaiBaseURL: 'https://api.example.com/v1',
      }),
    };

    await runModelCommand(
      ['model', 'verify'],
      {
        loadDotenv: rs.fn(),
        getModelConfig: rs.fn((intent: TIntent) => configs[intent]),
        verifyModel: rs.fn().mockResolvedValue({
          checks: [],
          requestCount: 0,
          passed: false,
          message: 'failed',
        }),
      },
      io,
    );

    const output = rs.mocked(io.stderr).mock.calls[0][0];
    expect(output).toContain(
      '# default (base URL not configured; using OpenAI SDK default)',
    );
    expect(output).toContain(
      "curl -X POST 'https://api.openai.com/v1/chat/completions'",
    );
  });

  it('keeps model eval as a reserved placeholder', async () => {
    const io = createIO();

    const exitCode = await runModelCommand(['model', 'eval'], {}, io);

    expect(exitCode).toBe(1);
    expect(io.stderr).toHaveBeenCalledWith(
      'midscene model eval is not implemented yet. It is reserved for future model evaluation suites.',
    );
  });
});
