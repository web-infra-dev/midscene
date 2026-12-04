import { createJevClient } from '@/ai-model/jev-client';
import * as jevImages from '@/ai-model/models/jev/image';
import { afterEach, beforeEach, expect, it, rs } from '@rstest/core';
import sharp from 'sharp';

const settings = {
  modelName: 'jev-test',
  baseURL: 'https://openrouter.ai/api/v1',
  apiKey: 'jev-only-key',
};
const request = {
  state: { criterion: 'The receipt is visible' },
  questions: {
    receipt: { type: 'noul' as const, instructions: 'Is the receipt visible?' },
  },
};
const response = (answers = { receipt: { type: 'noul', noul: 0.9 } }) =>
  new Response(
    JSON.stringify({
      model: 'provider-model',
      answers,
      usage: { input_tokens: 8, output_tokens: 2 },
    }),
  );
const envKeys = [
  'MIDSCENE_JEV_MODEL_NAME',
  'MIDSCENE_JEV_MODEL_BASE_URL',
  'MIDSCENE_JEV_MODEL_API_KEY',
  'MIDSCENE_JEV_MODEL_TIMEOUT',
  'MIDSCENE_MODEL_NAME',
  'MIDSCENE_MODEL_API_KEY',
  'MIDSCENE_INSIGHT_MODEL_NAME',
  'MIDSCENE_INSIGHT_MODEL_API_KEY',
];
let original: (string | undefined)[];
beforeEach(() => {
  original = envKeys.map((key) => process.env[key]);
  for (const key of envKeys) delete process.env[key];
});
afterEach(() => {
  envKeys.forEach((key, index) => {
    if (original[index] === undefined) delete process.env[key];
    else process.env[key] = original[index];
  });
  rs.restoreAllMocks();
});

it('does not borrow default or insight credentials, and needs no default model', async () => {
  process.env.MIDSCENE_MODEL_NAME = process.env.MIDSCENE_INSIGHT_MODEL_NAME =
    'other-model';
  process.env.MIDSCENE_MODEL_API_KEY =
    process.env.MIDSCENE_INSIGHT_MODEL_API_KEY = 'other-key';
  expect(() => createJevClient()).toThrow('MIDSCENE_JEV_MODEL_NAME');
  Reflect.deleteProperty(process.env, 'MIDSCENE_MODEL_NAME');
  Reflect.deleteProperty(process.env, 'MIDSCENE_INSIGHT_MODEL_NAME');
  Object.assign(process.env, {
    MIDSCENE_JEV_MODEL_NAME: settings.modelName,
    MIDSCENE_JEV_MODEL_BASE_URL: settings.baseURL,
    MIDSCENE_JEV_MODEL_API_KEY: settings.apiKey,
  });
  const fetch = rs.spyOn(globalThis, 'fetch').mockResolvedValue(response());
  const result = await createJevClient().decide(request);
  expect(result).toMatchObject({
    model: 'provider-model',
    answers: { receipt: { type: 'noul', noul: 0.9 } },
    usage: { prompt_tokens: 8, completion_tokens: 2 },
  });
  expect(fetch.mock.calls[0][0]).toBe(`${settings.baseURL}/systemone`);
  expect(fetch.mock.calls[0][1]?.headers).toMatchObject({
    Authorization: `Bearer ${settings.apiKey}`,
  });
});

it('uses explicit configuration and keeps exact prepared images for arbitrary question types', async () => {
  process.env.MIDSCENE_JEV_MODEL_API_KEY = 'environment-key';
  const input = `data:image/png;base64,${(
    await sharp({
      create: { width: 40, height: 20, channels: 3, background: 'white' },
    })
      .png()
      .toBuffer()
  ).toString('base64')}`;
  const answers = {
    pick: { type: 'choice', choice: 'save' },
    target: {
      type: 'box',
      box: { left: 0.1, top: 0.1, right: 0.3, bottom: 0.3 },
    },
    receipt: { type: 'noul', noul: 0.7 },
  };
  const fetch = rs
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(new Response(JSON.stringify({ answers })));
  const result = await createJevClient(settings).decide({
    ...request,
    images: { current: input },
    questions: {
      ...request.questions,
      pick: {
        type: 'choice',
        instructions: 'Which action?',
        criteria: { save: 'Save the draft' },
      },
      target: { type: 'box', instructions: 'Locate Save' },
    },
  });
  expect(result.answers).toEqual(answers);
  expect(result.model).toBe(settings.modelName);
  expect(result.preparedImages.current).toEqual({ imageBase64: input });
  const body = JSON.parse(fetch.mock.calls[0][1]?.body as string);
  expect(body.state.current.image_url.url).toBe(
    result.preparedImages.current.imageBase64,
  );
  expect(fetch.mock.calls[0][1]?.headers).toMatchObject({
    Authorization: `Bearer ${settings.apiKey}`,
  });
});

it.each([401, 429, 503])(
  'preserves HTTP %s and does not silently retry',
  async (status) => {
    const fetch = rs
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('provider failure', { status }));
    await expect(
      createJevClient(settings).decide(request),
    ).rejects.toMatchObject({ status, preparedImages: {} });
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);
it('rejects an invalid choice instead of returning a business decision', async () => {
  const fetch = rs.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(
      JSON.stringify({
        answers: { pick: { type: 'choice', choice: 'unknown' } },
      }),
    ),
  );
  await expect(
    createJevClient(settings).decide({
      state: {},
      questions: {
        pick: {
          type: 'choice',
          instructions: 'Choose',
          criteria: { save: 'Save' },
        },
      },
    }),
  ).rejects.toThrow('Invalid System One response');
  expect(fetch).toHaveBeenCalledTimes(1);
});
it('attaches prepared evidence on failures', async () => {
  const image = `data:image/png;base64,${(
    await sharp({
      create: { width: 300, height: 300, channels: 3, background: 'white' },
    })
      .png()
      .toBuffer()
  ).toString('base64')}`;
  rs.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{broken'));
  await expect(
    createJevClient(settings).decide({
      ...request,
      images: { current: image },
    }),
  ).rejects.toMatchObject({
    preparedImages: {
      current: {
        imageBase64: expect.stringContaining('data:image/'),
      },
    },
  });
});
it('forwards cancellation and stops an in-flight request', async () => {
  const controller = new AbortController();
  const failure = new Error('cancelled by caller');
  const fetch = rs
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async (_url, init) => {
      const signal = init!.signal!;
      const pending = new Promise<Response>((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        }),
      );
      controller.abort(failure);
      return pending;
    });
  await expect(
    createJevClient(settings).decide(request, { signal: controller.signal }),
  ).rejects.toBe(failure);
  expect(fetch).toHaveBeenCalledTimes(1);
  await expect(
    createJevClient(settings).decide(request, { signal: controller.signal }),
  ).rejects.toBe(failure);
  expect(fetch).toHaveBeenCalledTimes(1);
});
it('uses the independent timeout and validates it before dispatch', async () => {
  process.env.MIDSCENE_JEV_MODEL_TIMEOUT = '1';
  const fetch = rs
    .spyOn(globalThis, 'fetch')
    .mockImplementation(
      async (_url, init) =>
        new Promise<Response>((_resolve, reject) =>
          init!.signal!.addEventListener(
            'abort',
            () => reject(init!.signal!.reason),
            { once: true },
          ),
        ),
    );
  await expect(createJevClient(settings).decide(request)).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(() => createJevClient({ ...settings, timeoutMs: -1 })).toThrow(
    'timeoutMs',
  );
  expect(() => createJevClient({ ...settings, timeoutMs: Number.NaN })).toThrow(
    'timeoutMs',
  );
});

it('cancels image preparation without dispatching a late model request', async () => {
  let finish!: (
    image: Awaited<ReturnType<typeof jevImages.prepareJevImage>>,
  ) => void;
  const preparation = new Promise<
    Awaited<ReturnType<typeof jevImages.prepareJevImage>>
  >((resolve) => {
    finish = resolve;
  });
  const prepare = rs
    .spyOn(jevImages, 'prepareJevImage')
    .mockReturnValue(preparation);
  const fetch = rs.spyOn(globalThis, 'fetch');
  const controller = new AbortController();
  const failure = new Error('cancelled while preparing');
  const pending = createJevClient(settings).decide(
    { ...request, images: { current: 'data:image/png;base64,AQ==' } },
    { signal: controller.signal },
  );
  expect(prepare).toHaveBeenCalledTimes(1);
  controller.abort(failure);
  await expect(pending).rejects.toBe(failure);
  finish({
    imageBase64: 'data:image/png;base64,AQ==',
  } as Awaited<ReturnType<typeof jevImages.prepareJevImage>>);
  await Promise.resolve();
  expect(fetch).not.toHaveBeenCalled();
});

it('rejects images larger than 16 MiB before making a request', async () => {
  const fetch = rs.spyOn(globalThis, 'fetch');
  const image = `data:image/png;base64,${Buffer.alloc(16 * 1024 * 1024 + 1).toString('base64')}`;
  await expect(
    createJevClient(settings).decide({
      ...request,
      images: { current: image },
    }),
  ).rejects.toThrow('Jev image exceeds 16 MiB');
  expect(fetch).not.toHaveBeenCalled();
});

it('trims whitespace around model configuration values', async () => {
  const fetch = rs.spyOn(globalThis, 'fetch').mockResolvedValue(response());
  await createJevClient({
    modelName: `  ${settings.modelName}  `,
    baseURL: `  ${settings.baseURL}  `,
    apiKey: `  ${settings.apiKey}  `,
  }).decide(request);
  expect(fetch.mock.calls[0][0]).toBe(`${settings.baseURL}/systemone`);
  expect(fetch.mock.calls[0][1]?.headers).toMatchObject({
    Authorization: `Bearer ${settings.apiKey}`,
  });
  const body = JSON.parse(fetch.mock.calls[0][1]?.body as string);
  expect(body.model).toBe(settings.modelName);
});

it('preserves frozen errors without mutating them or throwing a TypeError', async () => {
  const frozen = Object.freeze(
    Object.assign(new Error('frozen image failure'), { status: 502 }),
  );
  rs.spyOn(jevImages, 'prepareJevImage').mockRejectedValueOnce(frozen);
  await expect(
    createJevClient(settings).decide({
      ...request,
      images: { current: 'data:image/png;base64,AQ==' },
    }),
  ).rejects.toMatchObject({
    message: 'frozen image failure',
    cause: frozen,
    status: 502,
    preparedImages: {},
  });

  const controller = new AbortController();
  const frozenReason = Object.freeze(new Error('frozen abort reason'));
  controller.abort(frozenReason);
  await expect(
    createJevClient(settings).decide(request, { signal: controller.signal }),
  ).rejects.toBe(frozenReason);
  expect('preparedImages' in frozenReason).toBe(false);
});

it('keeps evidence separate when concurrent requests share an abort reason', async () => {
  const controller = new AbortController();
  const reason = new Error('stop both requests');
  let started = 0;
  let ready!: () => void;
  const bothStarted = new Promise<void>((resolve) => {
    ready = resolve;
  });
  rs.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    if (++started === 2) ready();
    return new Promise<Response>((_resolve, reject) => {
      init!.signal!.addEventListener(
        'abort',
        () => reject(init!.signal!.reason),
        { once: true },
      );
    });
  });
  const client = createJevClient(settings);
  const images = ['data:image/png;base64,AQ==', 'data:image/png;base64,Ag=='];
  const pending = images.map((image) =>
    client
      .decide(
        {
          ...request,
          images: { current: image },
        },
        { signal: controller.signal },
      )
      .catch((error) => error),
  );
  await bothStarted;
  controller.abort(reason);
  const errors = await Promise.all(pending);
  expect(errors[0]).not.toBe(errors[1]);
  errors.forEach((error, index) => {
    expect(error).toMatchObject({
      message: reason.message,
      cause: reason,
      preparedImages: { current: { imageBase64: images[index] } },
    });
  });
  expect('preparedImages' in reason).toBe(false);
});

it('returns schema-parsed answers without unknown response fields', async () => {
  rs.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(
      JSON.stringify({
        answers: { receipt: { type: 'noul', noul: 0.9, extra: 'not public' } },
      }),
    ),
  );
  const result = await createJevClient(settings).decide(request);
  expect(result.answers).toEqual({ receipt: { type: 'noul', noul: 0.9 } });
});
