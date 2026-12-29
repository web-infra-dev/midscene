import { afterEach, expect, it, rs } from '@rstest/core';
import { GlobalConfigManager, ModelConfigManager } from '../../../src/env';

const chat = {
  MIDSCENE_MODEL_NAME: 'planner',
  MIDSCENE_MODEL_BASE_URL: 'https://planning.invalid',
  MIDSCENE_MODEL_API_KEY: 'chat-key',
  MIDSCENE_MODEL_FAMILY: 'qwen3-vl',
};

const replayLocate = {
  MIDSCENE_REPLAY_LOCATE_MODEL_FAMILY: 'midscene-echo',
  MIDSCENE_REPLAY_LOCATE_MODEL_NAME: 'midscene-echo-v26.3.ds2.clean',
  MIDSCENE_REPLAY_LOCATE_MODEL_BASE_URL: 'https://echo.invalid/v1',
};

afterEach(() => {
  rs.unstubAllEnvs();
});

it('resolves replay-locate from the environment and global overrides', () => {
  const env = new GlobalConfigManager();
  const models = new ModelConfigManager();
  models.registerGlobalConfigManager(env);
  env.registerModelConfigManager(models);
  for (const [key, value] of Object.entries({ ...chat, ...replayLocate }))
    rs.stubEnv(key, value);
  rs.stubEnv('MIDSCENE_REPLAY_LOCATE_MODEL_API_KEY', 'global-key');
  expect(models.getModelConfig('replay-locate')).toMatchObject({
    intent: 'replay-locate',
    slot: 'replay-locate',
    modelFamily: 'midscene-echo',
    modelName: replayLocate.MIDSCENE_REPLAY_LOCATE_MODEL_NAME,
    openaiBaseURL: replayLocate.MIDSCENE_REPLAY_LOCATE_MODEL_BASE_URL,
    openaiApiKey: 'global-key',
  });
  env.overrideAIConfig({
    ...chat,
    ...replayLocate,
    MIDSCENE_REPLAY_LOCATE_MODEL_NAME: 'override',
  });
  expect(models.getModelConfig('replay-locate').modelName).toBe('override');
  expect(models.getModelConfig('replay-locate').openaiApiKey).toBeUndefined();
});

it('isolates agent replay-locate settings and preserves zero limits', () => {
  rs.stubEnv('MIDSCENE_REPLAY_LOCATE_MODEL_API_KEY', 'global-key');
  const models = new ModelConfigManager({
    ...chat,
    ...replayLocate,
    MIDSCENE_REPLAY_LOCATE_MODEL_TIMEOUT: 0,
    MIDSCENE_REPLAY_LOCATE_MODEL_RETRY_COUNT: 0,
    MIDSCENE_REPLAY_LOCATE_MODEL_RETRY_INTERVAL: 0,
  });
  expect(models.getModelConfig('replay-locate')).toMatchObject({
    modelFamily: 'midscene-echo',
    timeout: 0,
    retryCount: 0,
    retryInterval: 0,
  });
  expect(models.getModelConfig('replay-locate').openaiApiKey).toBeUndefined();
  expect(models.getModelConfig('replay-locate')).toBe(
    models.getModelConfig('replay-locate'),
  );
});

it('requires a default model even when replay-locate is configured', () => {
  const models = new ModelConfigManager(replayLocate);
  expect(() => models.getModelConfig('replay-locate')).toThrow(
    'MIDSCENE_MODEL_NAME',
  );
});

it('allows normal calls without replay-locate and never falls back to the default', () => {
  const models = new ModelConfigManager(chat);
  expect(() => models.getModelConfig('replay-locate')).toThrow(
    'MIDSCENE_REPLAY_LOCATE_MODEL_NAME',
  );
  expect(models.getModelConfig('planning').modelName).toBe('planner');
});

it('parses replay-locate without inferring or restricting its family', () => {
  const models = new ModelConfigManager({
    ...chat,
    MIDSCENE_REPLAY_LOCATE_MODEL_NAME:
      replayLocate.MIDSCENE_REPLAY_LOCATE_MODEL_NAME,
    MIDSCENE_REPLAY_LOCATE_MODEL_BASE_URL:
      replayLocate.MIDSCENE_REPLAY_LOCATE_MODEL_BASE_URL,
  });
  expect(models.getModelConfig('replay-locate').modelFamily).toBeUndefined();
  const otherFamily = new ModelConfigManager({
    ...chat,
    ...replayLocate,
    MIDSCENE_REPLAY_LOCATE_MODEL_FAMILY: 'qwen3-vl',
  });
  expect(otherFamily.getModelConfig('planning').modelName).toBe('planner');
  expect(otherFamily.getModelConfig('replay-locate').modelFamily).toBe(
    'qwen3-vl',
  );
});

it.each(['TIMEOUT', 'RETRY_COUNT', 'RETRY_INTERVAL'])(
  'rejects negative replay-locate %s',
  (suffix) => {
    const key = `MIDSCENE_REPLAY_LOCATE_MODEL_${suffix}`;
    const models = new ModelConfigManager({
      ...chat,
      ...replayLocate,
      [key]: -1,
    });
    expect(() => models.getModelConfig('replay-locate')).toThrow(key);
  },
);

it('parses standard settings for replay-locate and validates even unused options', () => {
  const models = new ModelConfigManager({
    ...chat,
    ...replayLocate,
    MIDSCENE_REPLAY_LOCATE_MODEL_TEMPERATURE: 0.7,
    MIDSCENE_REPLAY_LOCATE_MODEL_REASONING_ENABLED: 'false',
    MIDSCENE_REPLAY_LOCATE_MODEL_EXTRA_BODY_JSON: '{"custom":true}',
    MIDSCENE_REPLAY_LOCATE_MODEL_PROTOCOL: 'openai-chat',
  });
  expect(models.getModelConfig('replay-locate')).toMatchObject({
    intent: 'replay-locate',
    slot: 'replay-locate',
    modelFamily: 'midscene-echo',
    temperature: 0.7,
    reasoningEnabled: false,
    extraBody: { custom: true },
    protocol: 'openai-chat',
    modelDescription: 'midscene-echo mode',
  });
  const invalid = new ModelConfigManager({
    ...chat,
    ...replayLocate,
    MIDSCENE_REPLAY_LOCATE_MODEL_EXTRA_BODY_JSON: '{',
  });
  expect(() => invalid.getModelConfig('replay-locate')).toThrow(
    'MIDSCENE_REPLAY_LOCATE_MODEL_EXTRA_BODY_JSON',
  );
});
