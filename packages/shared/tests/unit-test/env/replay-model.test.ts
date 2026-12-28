import { afterEach, expect, it, rs } from '@rstest/core';
import { GlobalConfigManager, ModelConfigManager } from '../../../src/env';

const chat = {
  MIDSCENE_MODEL_NAME: 'planner',
  MIDSCENE_MODEL_BASE_URL: 'https://planning.invalid',
  MIDSCENE_MODEL_API_KEY: 'chat-key',
  MIDSCENE_MODEL_FAMILY: 'qwen3-vl',
};

const replay = {
  MIDSCENE_REPLAY_MODEL_FAMILY: 'echo',
  MIDSCENE_REPLAY_MODEL_NAME: 'midscene-echo-v26.3.ds2.clean',
  MIDSCENE_REPLAY_MODEL_BASE_URL: 'https://echo.invalid/v1',
};

afterEach(() => rs.unstubAllEnvs());

it('resolves Replay from the environment and global overrides', () => {
  const env = new GlobalConfigManager();
  const models = new ModelConfigManager();
  models.registerGlobalConfigManager(env);
  env.registerModelConfigManager(models);
  for (const [key, value] of Object.entries({ ...chat, ...replay }))
    rs.stubEnv(key, value);
  rs.stubEnv('MIDSCENE_REPLAY_MODEL_API_KEY', 'global-key');
  expect(models.getModelConfig('replay')).toMatchObject({
    intent: 'replay',
    slot: 'replay',
    modelFamily: 'echo',
    modelName: replay.MIDSCENE_REPLAY_MODEL_NAME,
    openaiBaseURL: replay.MIDSCENE_REPLAY_MODEL_BASE_URL,
    openaiApiKey: 'global-key',
  });
  env.overrideAIConfig({
    ...chat,
    ...replay,
    MIDSCENE_REPLAY_MODEL_NAME: 'override',
  });
  expect(models.getModelConfig('replay').modelName).toBe('override');
  expect(models.getModelConfig('replay').openaiApiKey).toBeUndefined();
});

it('isolates agent Replay settings and preserves zero limits', () => {
  rs.stubEnv('MIDSCENE_REPLAY_MODEL_API_KEY', 'global-key');
  const models = new ModelConfigManager({
    ...chat,
    ...replay,
    MIDSCENE_REPLAY_MODEL_TIMEOUT: 0,
    MIDSCENE_REPLAY_MODEL_RETRY_COUNT: 0,
    MIDSCENE_REPLAY_MODEL_RETRY_INTERVAL: 0,
  });
  expect(models.getModelConfig('replay')).toMatchObject({
    modelFamily: 'echo',
    timeout: 0,
    retryCount: 0,
    retryInterval: 0,
  });
  expect(models.getModelConfig('replay').openaiApiKey).toBeUndefined();
  expect(models.getModelConfig('replay')).toBe(models.getModelConfig('replay'));
});

it('requires a default model even when Replay is configured', () => {
  const models = new ModelConfigManager(replay);
  expect(() => models.getModelConfig('replay')).toThrow('MIDSCENE_MODEL_NAME');
});

it('allows normal calls without Replay and never falls back to the default for Replay', () => {
  const models = new ModelConfigManager(chat);
  expect(() => models.getModelConfig('replay')).toThrow(
    'MIDSCENE_REPLAY_MODEL_NAME',
  );
  expect(models.getModelConfig('planning').modelName).toBe('planner');
});

it('parses Replay without inferring or restricting its family', () => {
  const models = new ModelConfigManager({
    ...chat,
    MIDSCENE_REPLAY_MODEL_NAME: replay.MIDSCENE_REPLAY_MODEL_NAME,
    MIDSCENE_REPLAY_MODEL_BASE_URL: replay.MIDSCENE_REPLAY_MODEL_BASE_URL,
  });
  expect(models.getModelConfig('replay').modelFamily).toBeUndefined();
  const otherFamily = new ModelConfigManager({
    ...chat,
    ...replay,
    MIDSCENE_REPLAY_MODEL_FAMILY: 'qwen3-vl',
  });
  expect(otherFamily.getModelConfig('planning').modelName).toBe('planner');
  expect(otherFamily.getModelConfig('replay').modelFamily).toBe('qwen3-vl');
});

it.each(['TIMEOUT', 'RETRY_COUNT', 'RETRY_INTERVAL'])(
  'rejects negative Replay %s',
  (suffix) => {
    const key = `MIDSCENE_REPLAY_MODEL_${suffix}`;
    const models = new ModelConfigManager({ ...chat, ...replay, [key]: -1 });
    expect(() => models.getModelConfig('replay')).toThrow(key);
  },
);

it('parses standard settings for Replay and validates even unused options', () => {
  const models = new ModelConfigManager({
    ...chat,
    ...replay,
    MIDSCENE_REPLAY_MODEL_TEMPERATURE: 0.7,
    MIDSCENE_REPLAY_MODEL_REASONING_ENABLED: 'false',
    MIDSCENE_REPLAY_MODEL_EXTRA_BODY_JSON: '{"custom":true}',
    MIDSCENE_REPLAY_MODEL_PROTOCOL: 'openai-chat',
  });
  expect(models.getModelConfig('replay')).toMatchObject({
    intent: 'replay',
    slot: 'replay',
    modelFamily: 'echo',
    temperature: 0.7,
    reasoningEnabled: false,
    extraBody: { custom: true },
    protocol: 'openai-chat',
    modelDescription: 'echo mode',
  });
  const invalid = new ModelConfigManager({
    ...chat,
    ...replay,
    MIDSCENE_REPLAY_MODEL_EXTRA_BODY_JSON: '{',
  });
  expect(() => invalid.getModelConfig('replay')).toThrow(
    'MIDSCENE_REPLAY_MODEL_EXTRA_BODY_JSON',
  );
});
