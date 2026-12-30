import { dumpActionParam, findAllMidsceneLocatorField } from '@/common';
import { getMidsceneLocationSchema } from '@/index';
import { describe, expect, it, rs } from '@rstest/core';
import { z } from 'zod';
describe('findAllMidsceneLocatorField', () => {
  it('findAllMidsceneLocatorField', () => {
    const result = findAllMidsceneLocatorField(
      z.object({
        a: getMidsceneLocationSchema(),
        b: z.string(),
        c: getMidsceneLocationSchema().optional().describe('ccccc'),
      }),
    );
    expect(result).toEqual(['a', 'c']);
  });

  it('findAllMidsceneLocatorField - non match', () => {
    const result = findAllMidsceneLocatorField(
      z.object({
        b: z.string(),
      }),
    );
    expect(result).toEqual([]);
  });

  it('findAllMidsceneLocatorField - requiredOnly parameter', () => {
    const schema = z.object({
      a: getMidsceneLocationSchema(),
      b: z.string(),
      c: getMidsceneLocationSchema().optional().describe('optional locator'),
      d: getMidsceneLocationSchema().describe('required locator'),
    });

    // Test default behavior (requiredOnly = false, should return all locator fields)
    const allResult = findAllMidsceneLocatorField(schema);
    expect(allResult).toEqual(['a', 'c', 'd']);

    // Test requiredOnly = false explicitly
    const allResultExplicit = findAllMidsceneLocatorField(schema, false);
    expect(allResultExplicit).toEqual(['a', 'c', 'd']);

    // Test requiredOnly = true (should only return required locator fields)
    const requiredOnlyResult = findAllMidsceneLocatorField(schema, true);
    expect(requiredOnlyResult).toEqual(['a', 'd']);
  });
});

describe('dumpActionParam', () => {
  it('should handle various locator field scenarios', () => {
    const schema = z.object({
      foo: z.string(),
      locator1: getMidsceneLocationSchema(),
      locator2: getMidsceneLocationSchema().optional(),
      locator3: getMidsceneLocationSchema().optional(),
      bar: z.number(),
      baz: z.boolean().optional(),
    });

    // Test case 1: Valid locators with prompts
    const input1 = {
      foo: 'test',
      locator1: {
        prompt: 'first locator',
        center: [100, 200],
        rect: { left: 50, top: 100, width: 100, height: 50 },
      },
      locator2: {
        prompt: 'second locator',
        center: [200, 300],
        rect: { left: 150, top: 200, width: 100, height: 50 },
      },
      bar: 42,
      baz: true,
    };

    const result1 = dumpActionParam(input1, schema);
    expect(result1).toMatchInlineSnapshot(`
      {
        "bar": 42,
        "baz": true,
        "foo": "test",
        "locator1": "first locator",
        "locator2": "second locator",
      }
    `);

    // Test case 2: Missing optional locator
    const input2 = {
      foo: 'test2',
      locator1: {
        prompt: 'only locator',
        center: [50, 100],
        rect: { left: 25, top: 50, width: 50, height: 25 },
      },
      bar: 24,
    };

    const result2 = dumpActionParam(input2, schema);
    expect(result2).toMatchInlineSnapshot(`
      {
        "bar": 24,
        "foo": "test2",
        "locator1": "only locator",
      }
    `);
  });

  it('should format locator fields that have image arrays', () => {
    const schema = z.object({
      locator: getMidsceneLocationSchema(),
    });

    const inputWithImages = {
      locator: {
        prompt: {
          prompt: 'find the button',
          images: [
            { name: 'button1.png', url: 'data:image/png;base64,xyz' },
            { name: 'button2.png', url: 'https://example.com/img.png' },
          ],
        },
        center: [100, 200],
        rect: { left: 50, top: 100, width: 100, height: 50 },
      },
    };

    const resultWithImages = dumpActionParam(inputWithImages, schema);
    expect(resultWithImages).toMatchInlineSnapshot(`
      {
        "locator": "find the button (with 2 images)",
      }
    `);

    const inputWithOneImage = {
      locator: {
        prompt: {
          prompt: 'find the text',
          images: [{ name: 'text.png', url: 'data:image/png;base64,abc' }],
        },
        center: [100, 200],
        rect: { left: 50, top: 100, width: 100, height: 50 },
      },
    };

    const resultWithOneImage = dumpActionParam(inputWithOneImage, schema);
    expect(resultWithOneImage).toMatchInlineSnapshot(`
      {
        "locator": "find the text (with 1 image)",
      }
    `);

    const inputWithEmptyImages = {
      locator: {
        prompt: {
          prompt: 'find the link',
          images: [],
        },
        center: [100, 200],
        rect: { left: 50, top: 100, width: 100, height: 50 },
      },
    };

    const resultWithEmptyImages = dumpActionParam(inputWithEmptyImages, schema);
    expect(resultWithEmptyImages).toMatchInlineSnapshot(`
      {
        "locator": "find the link",
      }
    `);
  });

  it('should handle edge cases and invalid inputs', () => {
    const schema = z.object({
      foo: z.string(),
      locator1: getMidsceneLocationSchema(),
      locator2: getMidsceneLocationSchema().optional(),
      bar: z.number().optional(),
    });

    // Test case 1: Invalid locator value (string instead of object)
    const input1 = {
      foo: 'test',
      locator1: 'invalid_locator_value',
      bar: 123,
    };

    const result1 = dumpActionParam(input1, schema);
    expect(result1).toMatchInlineSnapshot(`
      {
        "bar": 123,
        "foo": "test",
        "locator1": "invalid_locator_value",
      }
    `);

    // Test case 2: Locator without prompt
    const input2 = {
      foo: 'test2',
      locator1: {
        // missing prompt
        center: [100, 200],
        rect: { left: 50, top: 100, width: 100, height: 50 },
      },
      locator2: {
        prompt: 'valid locator',
        center: [200, 300],
        rect: { left: 150, top: 200, width: 100, height: 50 },
      },
    };

    const result2 = dumpActionParam(input2, schema);
    expect(result2).toMatchInlineSnapshot(`
      {
        "foo": "test2",
        "locator1": {
          "center": [
            100,
            200,
          ],
          "rect": {
            "height": 50,
            "left": 50,
            "top": 100,
            "width": 100,
          },
        },
        "locator2": "valid locator",
      }
    `);

    // Test case 3: Empty object
    const emptySchema = z.object({
      foo: z.string().optional(),
      locator: getMidsceneLocationSchema().optional(),
    });
    const emptyInput = {};

    const result3 = dumpActionParam(emptyInput, emptySchema);
    expect(result3).toMatchInlineSnapshot('{}');
  });

  it('should handle non-locator fields unchanged', () => {
    const schema = z.object({
      stringField: z.string(),
      numberField: z.number(),
      booleanField: z.boolean(),
      optionalString: z.string().optional(),
      arrayField: z.array(z.string()),
      objectField: z.object({
        nested: z.string(),
      }),
    });

    const input = {
      stringField: 'test string',
      numberField: 42,
      booleanField: true,
      optionalString: 'optional value',
      arrayField: ['item1', 'item2'],
      objectField: {
        nested: 'nested value',
      },
    };

    const result = dumpActionParam(input, schema);
    expect(result).toMatchInlineSnapshot(`
      {
        "arrayField": [
          "item1",
          "item2",
        ],
        "booleanField": true,
        "numberField": 42,
        "objectField": {
          "nested": "nested value",
        },
        "optionalString": "optional value",
        "stringField": "test string",
      }
    `);
  });

  it('should return empty object when input is not a plain object', () => {
    const schema = z.object({
      name: z.string(),
    });

    // String input was causing the bug: "com.example.app" spread into {0: 'c', 1: 'o', ...}
    expect(dumpActionParam('com.example.app' as any, schema)).toEqual({});
    expect(dumpActionParam(['a', 'b', 'c'] as any, schema)).toEqual({});
    expect(dumpActionParam(null as any, schema)).toEqual({});
    expect(dumpActionParam(12345 as any, schema)).toEqual({});
  });
});
