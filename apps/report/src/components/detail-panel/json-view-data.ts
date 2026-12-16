export function sanitizeJsonViewData(
  value: unknown,
  seen = new WeakSet<object>(),
): unknown {
  if (typeof value === 'string') {
    // Keep short examples readable. A long image data URI in any field can
    // overwhelm the JSON view, so use a display-only heuristic here.
    if (value.length > 1000 && value.startsWith('data:image')) {
      return '[embedded image omitted]';
    }
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeJsonViewData(item, seen));
  }

  if (typeof value === 'object' && value !== null) {
    if (seen.has(value)) {
      return '[Circular]';
    }
    seen.add(value);

    const result: Record<string, unknown> = {};
    const descriptors = Object.getOwnPropertyDescriptors(value);
    for (const [key, descriptor] of Object.entries(descriptors)) {
      let fieldValue: unknown;
      if ('value' in descriptor) {
        fieldValue = descriptor.value;
      } else if (descriptor.get) {
        // Avoid loading a lazy screenshot just to check its length.
        if (key === 'base64') continue;
        fieldValue = descriptor.get.call(value);
      } else {
        continue;
      }

      result[key] = sanitizeJsonViewData(fieldValue, seen);
    }

    seen.delete(value);
    return result;
  }

  return value;
}
