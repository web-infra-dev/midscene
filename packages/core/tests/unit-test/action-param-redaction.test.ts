import { redactActionParamForLog } from '@/agent/action-param-redaction';
import { describe, expect, it } from '@rstest/core';

describe('redactActionParamForLog', () => {
  it('redacts the Input value without mutating the original param', () => {
    const param = {
      value: 's3cr3t-password',
      mode: 'replace',
    };
    const redacted = redactActionParamForLog('Input', param);

    expect(redacted).toEqual({
      value: '[redacted]',
      mode: 'replace',
    });
    expect(param.value).toBe('s3cr3t-password');
  });

  it('leaves non-Input action params unchanged', () => {
    const param = { keyName: 'Enter' };
    expect(redactActionParamForLog('KeyboardPress', param)).toBe(param);
  });

  it('handles non-object params', () => {
    expect(redactActionParamForLog('Input', undefined)).toBeUndefined();
    expect(redactActionParamForLog('Input', null)).toBeNull();
    expect(redactActionParamForLog('Input', 'plain')).toBe('plain');
  });
});
