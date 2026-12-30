/**
 * Redact sensitive action parameters before they are written to debug logs.
 *
 * Input values may contain credentials, either resolved from secret
 * placeholders or passed directly. Debug logs are persisted to files in Node,
 * so the raw value must not be logged.
 */
export function redactActionParamForLog<T>(actionType: string, param: T): T {
  if (
    actionType !== 'Input' ||
    !param ||
    typeof param !== 'object' ||
    Array.isArray(param) ||
    !('value' in param)
  ) {
    return param;
  }

  const redacted = {
    ...(param as Record<string, unknown>),
    value: '[redacted]',
  };
  return redacted as T;
}
