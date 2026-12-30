import { describe, expect, it } from '@rstest/core';
import {
  hasSecretPlaceholders,
  resolveSecrets,
  resolveSecretsInObject,
  secretPlaceholdersGuidanceForPrompt,
} from '../../src/agent/secret-resolver';

describe('secret-resolver', () => {
  describe('hasSecretPlaceholders', () => {
    it('should return true for strings with secret placeholders', () => {
      expect(hasSecretPlaceholders('{{secret:username}}')).toBe(true);
      expect(hasSecretPlaceholders('Log in with {{secret:username}}')).toBe(
        true,
      );
      expect(
        hasSecretPlaceholders('{{secret:username}} and {{secret:password}}'),
      ).toBe(true);
      expect(hasSecretPlaceholders('{{ secret: username }}')).toBe(true);
    });

    it('should return false for strings without secret placeholders', () => {
      expect(hasSecretPlaceholders('hello world')).toBe(false);
      expect(hasSecretPlaceholders('{{other:value}}')).toBe(false);
      expect(hasSecretPlaceholders('{secret:username}')).toBe(false);
      expect(hasSecretPlaceholders('{{secret:}}')).toBe(false);
      expect(hasSecretPlaceholders('')).toBe(false);
    });

    it('should not leak global regex state between calls', () => {
      expect(hasSecretPlaceholders('{{secret:username}}')).toBe(true);
      expect(hasSecretPlaceholders('{{secret:username}}')).toBe(true);
      expect(hasSecretPlaceholders('{{secret:password}}')).toBe(true);
    });
  });

  describe('resolveSecrets', () => {
    it('should resolve single secret placeholder', () => {
      const result = resolveSecrets('{{secret:username}}', {
        username: 'admin',
      });
      expect(result).toBe('admin');
    });

    it('should resolve multiple secret placeholders', () => {
      const result = resolveSecrets(
        'Log in with {{secret:username}} and {{secret:password}}',
        { username: 'admin', password: 'secret123' },
      );
      expect(result).toBe('Log in with admin and secret123');
    });

    it('should handle placeholders with spaces around the key', () => {
      const result = resolveSecrets('{{secret: username }}', {
        username: 'admin',
      });
      expect(result).toBe('admin');
    });

    it('should handle placeholders with spaces around the secret marker', () => {
      const result = resolveSecrets('{{ secret : username }}', {
        username: 'admin',
      });
      expect(result).toBe('admin');
    });

    it('should return original string when no placeholders present', () => {
      const result = resolveSecrets('hello world', { username: 'admin' });
      expect(result).toBe('hello world');
    });

    it('should return original string when secrets is undefined', () => {
      const result = resolveSecrets('hello world', undefined);
      expect(result).toBe('hello world');
    });

    it('should return original string when secrets is empty', () => {
      const result = resolveSecrets('hello world', {});
      expect(result).toBe('hello world');
    });

    it('should throw error when secret key is not found', () => {
      expect(() =>
        resolveSecrets('{{secret:unknown}}', { username: 'admin' }),
      ).toThrow('Secret "unknown" not found in secrets configuration');
    });

    it('should throw when a placeholder resolves to a prototype property', () => {
      expect(() =>
        resolveSecrets('{{secret:toString}}', { username: 'admin' }),
      ).toThrow('Secret "toString" not found in secrets configuration');
    });

    it('should throw when a secret placeholder key is empty', () => {
      expect(() => resolveSecrets('{{secret:   }}', {})).toThrow(
        'Secret placeholder key must not be empty',
      );
    });

    it('should throw when a secret value is not a string', () => {
      expect(() =>
        resolveSecrets('{{secret:password}}', {
          password: undefined as unknown as string,
        }),
      ).toThrow('Secret "password" must be a string');
    });

    it('should throw error when placeholders exist but no secrets provided', () => {
      expect(() => resolveSecrets('{{secret:username}}', undefined)).toThrow(
        'Secret placeholder(s) found but no secrets configured',
      );
    });

    it('should throw error when placeholders exist but secrets is empty', () => {
      expect(() => resolveSecrets('{{secret:username}}', {})).toThrow(
        'Secret placeholder(s) found but no secrets configured',
      );
    });

    it('should handle same placeholder multiple times', () => {
      const result = resolveSecrets(
        '{{secret:username}} and {{secret:username}} again',
        { username: 'admin' },
      );
      expect(result).toBe('admin and admin again');
    });

    it('should handle special characters in secret values', () => {
      const result = resolveSecrets('{{secret:password}}', {
        password: 'p@ss!w0rd#$%',
      });
      expect(result).toBe('p@ss!w0rd#$%');
    });

    it('should treat replacement patterns in secret values literally', () => {
      const result = resolveSecrets('{{secret:password}}', {
        password: '$&$`$1',
      });
      expect(result).toBe('$&$`$1');
    });

    it('should not resolve placeholders introduced by a secret value', () => {
      const result = resolveSecrets('{{secret:outer}}', {
        outer: '{{secret:inner}}',
        inner: 'should-not-appear',
      });
      expect(result).toBe('{{secret:inner}}');
    });
  });

  describe('resolveSecretsInObject', () => {
    it('should resolve secrets in string values', () => {
      const result = resolveSecretsInObject(
        { value: '{{secret:password}}', name: 'test' },
        { password: 'secret123' },
      );
      expect(result).toEqual({ value: 'secret123', name: 'test' });
    });

    it('should resolve multiple string values', () => {
      const result = resolveSecretsInObject(
        {
          username: '{{secret:username}}',
          password: '{{secret:password}}',
          other: 'plain',
        },
        { username: 'admin', password: 'secret123' },
      );
      expect(result).toEqual({
        username: 'admin',
        password: 'secret123',
        other: 'plain',
      });
    });

    it('should resolve secrets in nested objects and arrays', () => {
      const result = resolveSecretsInObject(
        {
          value: '{{secret:password}}',
          nested: {
            items: ['plain', '{{secret:username}}'],
          },
        },
        { username: 'admin', password: 'secret123' },
      );
      expect(result).toEqual({
        value: 'secret123',
        nested: {
          items: ['plain', 'admin'],
        },
      });
    });

    it('should not modify non-string values', () => {
      const result = resolveSecretsInObject(
        { value: '{{secret:password}}', count: 42, flag: true },
        { password: 'secret123' },
      );
      expect(result).toEqual({
        value: 'secret123',
        count: 42,
        flag: true,
      });
    });

    it('should return the original object when there are no placeholders', () => {
      const obj = { value: 'plain' };
      expect(resolveSecretsInObject(obj, undefined)).toBe(obj);
      expect(resolveSecretsInObject(obj, { password: 'secret123' })).toBe(obj);
    });

    it('should throw when placeholders exist but no secrets are configured', () => {
      expect(() =>
        resolveSecretsInObject({ value: '{{secret:password}}' }, undefined),
      ).toThrow('Secret placeholder(s) found but no secrets configured');
      expect(() =>
        resolveSecretsInObject({ value: '{{secret:password}}' }, {}),
      ).toThrow('Secret placeholder(s) found but no secrets configured');
    });

    it('should not mutate the original object', () => {
      const original = { value: '{{secret:password}}' };
      const result = resolveSecretsInObject(original, {
        password: 'secret123',
      });
      expect(original.value).toBe('{{secret:password}}');
      expect(result.value).toBe('secret123');
    });
  });

  describe('secretPlaceholdersGuidanceForPrompt', () => {
    it('should return guidance for prompts with placeholders', () => {
      const guidance = secretPlaceholdersGuidanceForPrompt(
        'Log in with {{secret:username}}',
      );
      expect(guidance).toContain('<secret_placeholders>');
      expect(guidance).toContain('{{secret:<name>}}');
      expect(guidance).toContain('exactly as written');
    });

    it('should return an empty string for prompts without placeholders', () => {
      expect(secretPlaceholdersGuidanceForPrompt('Log in')).toBe('');
    });
  });
});
