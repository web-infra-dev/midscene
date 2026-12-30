/**
 * Secret resolver for JIT (Just-In-Time) encryption.
 *
 * When performing automated operations that require login, sending account
 * credentials in plaintext to the LLM may violate compliance requirements.
 * The secret resolver allows users to register sensitive information locally
 * and reference it through placeholders in prompts.
 *
 * The LLM only sees the placeholders (e.g. `{{secret:username}}`), and the
 * actual values are resolved locally just before the input action is executed.
 */

/**
 * The placeholder pattern for secrets: {{secret:key}}
 */
const SECRET_PLACEHOLDER_PATTERN = String.raw`\{\{\s*secret\s*:\s*([^}]+?)\s*\}\}`;

function createSecretPlaceholderRegex(): RegExp {
  return new RegExp(SECRET_PLACEHOLDER_PATTERN, 'g');
}

function formatSecretKeys(keys: Iterable<string>): string {
  return [...keys].map((key) => `"${key}"`).join(', ');
}

function assertSecretValue(
  key: string,
  value: unknown,
): asserts value is string {
  if (typeof value !== 'string') {
    throw new Error(
      `Secret "${key}" must be a string, but received ${typeof value}.`,
    );
  }
}

/**
 * Check if a string contains secret placeholders.
 */
export function hasSecretPlaceholders(value: string): boolean {
  return new RegExp(SECRET_PLACEHOLDER_PATTERN).test(value);
}

/**
 * Resolve secret placeholders in a string.
 *
 * @param value - The string containing placeholders like `{{secret:username}}`
 * @param secrets - The secrets map containing actual values
 * @returns The string with placeholders replaced by actual values
 * @throws Error if a referenced secret is not found in the secrets map
 *
 * @example
 * ```typescript
 * const result = resolveSecrets(
 *   'Log in with {{secret:username}} and {{secret:password}}',
 *   { username: 'admin', password: 'secret123' }
 * );
 * // result: 'Log in with admin and secret123'
 * ```
 */
export function resolveSecrets(
  value: string,
  secrets: Record<string, string> | undefined,
): string {
  if (!hasSecretPlaceholders(value)) {
    return value;
  }

  const missingKeys = new Set<string>();
  const resolved = value.replace(
    createSecretPlaceholderRegex(),
    (match, rawKey: string) => {
      const trimmedKey = rawKey.trim();
      if (!trimmedKey) {
        throw new Error('Secret placeholder key must not be empty.');
      }
      if (
        !secrets ||
        !Object.prototype.hasOwnProperty.call(secrets, trimmedKey)
      ) {
        missingKeys.add(trimmedKey);
        return match;
      }
      const secret = secrets[trimmedKey];
      assertSecretValue(trimmedKey, secret);
      return secret;
    },
  );

  if (missingKeys.size > 0) {
    if (!secrets || Object.keys(secrets).length === 0) {
      throw new Error(
        `Secret placeholder(s) found but no secrets configured: ${formatSecretKeys(missingKeys)}. Please provide secrets in agent options.`,
      );
    }
    const missing = [...missingKeys];
    const available = formatSecretKeys(Object.keys(secrets));
    if (missing.length === 1) {
      throw new Error(
        `Secret "${missing[0]}" not found in secrets configuration. Available secrets: ${available}.`,
      );
    }
    throw new Error(
      `Secrets ${formatSecretKeys(missing)} not found in secrets configuration. Available secrets: ${available}.`,
    );
  }

  return resolved;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function resolveSecretsDeep(
  value: unknown,
  secrets: Record<string, string> | undefined,
): unknown {
  if (typeof value === 'string') {
    return hasSecretPlaceholders(value)
      ? resolveSecrets(value, secrets)
      : value;
  }

  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item) => {
      const resolved = resolveSecretsDeep(item, secrets);
      if (resolved !== item) {
        changed = true;
      }
      return resolved;
    });
    return changed ? next : value;
  }

  if (isPlainObject(value)) {
    let changed = false;
    const next: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      const resolved = resolveSecretsDeep(item, secrets);
      if (resolved !== item) {
        changed = true;
      }
      next[key] = resolved;
    }
    return changed ? next : value;
  }

  return value;
}

/**
 * Resolve secret placeholders in a value's nested string values.
 *
 * Strings, arrays, and plain objects are traversed. Other values are returned
 * unchanged. The original value is not mutated; when nothing changes, the
 * original reference is returned.
 *
 * @param value - The value containing string values with placeholders
 * @param secrets - The secrets map containing actual values
 * @returns A value with placeholders replaced by actual values
 */
export function resolveSecretsInObject<T>(
  value: T,
  secrets: Record<string, string> | undefined,
): T {
  return resolveSecretsDeep(value, secrets) as T;
}

/**
 * Build optional planning guidance when a prompt contains secret placeholders.
 *
 * The LLM cannot see the real secret values, so it must preserve the
 * placeholders in action parameters for local resolution at execution time.
 */
export function secretPlaceholdersGuidanceForPrompt(prompt: string): string {
  if (!hasSecretPlaceholders(prompt)) {
    return '';
  }
  return '\n\n<secret_placeholders>\nThe instruction may contain placeholders in the form {{secret:<name>}}. When an action requires one of these values, pass the placeholder text exactly as written in the instruction instead of guessing or fabricating the real value.\n</secret_placeholders>';
}
