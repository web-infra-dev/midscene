import {
  type MidsceneYamlTargetConfig,
  midsceneYamlTargetKeys,
} from '@midscene/core/yaml';

import { getDebug } from '@midscene/shared/logger';

export { defaultConfig } from './default-config';

/** Keep only target overrides before merging them into a YAML script. */
export function pickYamlTargetConfig(
  config: MidsceneYamlTargetConfig,
): MidsceneYamlTargetConfig {
  const targetConfig: MidsceneYamlTargetConfig = {};

  for (const target of midsceneYamlTargetKeys) {
    const value = config[target];
    if (typeof value !== 'undefined') {
      Object.assign(targetConfig, { [target]: value });
    }
  }

  return targetConfig;
}

// Convert kebab-case to camelCase
function kebabToCamel(str: string): string {
  return str.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
}

// Convert camelCase to kebab-case
function camelToKebab(str: string): string {
  return str
    .replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)
    .replace(/^-/, ''); // Remove leading dash if present
}

export function normalizeYamlTargetOptions(argv: Record<string, any>) {
  getDebug('midscene:cli')('argv', argv);
  // Transform arguments: ensure both kebab-case and camelCase versions exist
  const transformedArgv = { ...argv };

  // Helper function to ensure both formats exist for all keys in an object
  const ensureBothFormats = (obj: Record<string, any>): Record<string, any> => {
    const result: Record<string, any> = {};
    Object.keys(obj).forEach((key) => {
      const camelKey = kebabToCamel(key);
      const kebabKey = camelToKebab(key);
      // Store both formats
      result[kebabKey] = obj[key];
      result[camelKey] = obj[key];
    });
    return result;
  };

  for (const target of midsceneYamlTargetKeys) {
    if (argv[target] && typeof argv[target] === 'object') {
      transformedArgv[target] = ensureBothFormats(argv[target]);
    }
  }
  return transformedArgv;
}
