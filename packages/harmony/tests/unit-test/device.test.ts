import * as fsActual from 'node:fs' with { rstest: 'importActual' };
import type { ExecutorContext } from '@midscene/core';
import * as CoreUtils from '@midscene/core/utils';
import { imageInfoOfBuffer } from '@midscene/shared/img';
import { afterEach, beforeEach, describe, expect, it, rs } from '@rstest/core';
import type { HarmonyDeviceInputOpt } from '../../src/device';

// Mock HdcClient
const mockHdc = {
  getScreenInfo: rs.fn().mockResolvedValue({ width: 1216, height: 2688 }),
  shell: rs.fn().mockResolvedValue(''),
  click: rs.fn().mockResolvedValue(undefined),
  doubleClick: rs.fn().mockResolvedValue(undefined),
  longClick: rs.fn().mockResolvedValue(undefined),
  inputText: rs.fn().mockResolvedValue(undefined),
  keyEvent: rs.fn().mockResolvedValue(undefined),
  swipe: rs.fn().mockResolvedValue(undefined),
  fling: rs.fn().mockResolvedValue(undefined),
  drag: rs.fn().mockResolvedValue(undefined),
  screenshot: rs
    .fn()
    .mockResolvedValue(
      'success: snapshot display 0 , write to /data/local/tmp/ms_screen.jpeg as jpeg, width 1216, height 2688',
    ),
  fileRecv: rs.fn().mockResolvedValue(undefined),
  startAbility: rs.fn().mockResolvedValue(undefined),
  launchBundle: rs.fn().mockResolvedValue(undefined),
  forceStop: rs.fn().mockResolvedValue(undefined),
  clearTextField: rs.fn().mockResolvedValue(undefined),
};

rs.mock('../../src/hdc', () => ({
  HdcClient: rs.fn().mockImplementation(() => mockHdc),
}));

rs.mock('node:fs', () => ({
  ...fsActual,
  default: {
    ...fsActual,
    promises: {
      readFile: rs.fn().mockResolvedValue(Buffer.from('fake-image-data')),
    },
  },
  unlink: rs.fn((_path, cb) => cb?.(null)),
}));

rs.mock('@midscene/core/utils', () => ({
  getTmpFile: rs.fn().mockReturnValue('/tmp/test-screenshot.jpeg'),
  sleep: rs.fn().mockResolvedValue(undefined),
}));

rs.mock('@midscene/shared/img', () => ({
  imageInfoOfBuffer: rs.fn().mockResolvedValue({ width: 1216, height: 2688 }),
}));

// Top-level dynamic import so the mocks above are registered first.
const { HarmonyDevice } = await import('../../src/device');

describe('HarmonyDevice', () => {
  let device: InstanceType<typeof HarmonyDevice>;

  beforeEach(() => {
    rs.clearAllMocks();
    rs.mocked(imageInfoOfBuffer).mockResolvedValue({
      width: 1216,
      height: 2688,
    } as Awaited<ReturnType<typeof imageInfoOfBuffer>>);
    mockHdc.getScreenInfo.mockResolvedValue({ width: 1216, height: 2688 });
    device = new HarmonyDevice('test-device-id');
  });

  afterEach(async () => {
    if (device) {
      await device.destroy();
    }
  });

  it('lets custom action readiness replace the extra scroll settling delay', async () => {
    const scroll = rs
      .spyOn(device as any, 'scrollDown')
      .mockResolvedValue(undefined);
    const delay = rs.spyOn(CoreUtils, 'sleep').mockResolvedValue(undefined);
    try {
      const action = device
        .actionSpace()
        .find((item) => item.name === 'Scroll')!;
      await action.call(
        { direction: 'down', scrollType: 'singleAction', distance: 100 },
        { task: {}, skipDefaultWait: true } as ExecutorContext,
      );
      expect(scroll).toHaveBeenCalledOnce();
      expect(delay).not.toHaveBeenCalledWith(500);
      await action.call(
        { direction: 'down', scrollType: 'singleAction', distance: 100 },
        { task: {} } as ExecutorContext,
      );
      expect(delay).toHaveBeenCalledWith(500);
    } finally {
      scroll.mockRestore();
      delay.mockRestore();
    }
  });

  describe('constructor', () => {
    it('should create device with deviceId', () => {
      expect(device).toBeDefined();
      expect(device.interfaceType).toBe('harmony');
    });

    it('should throw if deviceId is empty', () => {
      expect(() => new HarmonyDevice('')).toThrow(
        'deviceId is required for HarmonyDevice',
      );
    });

    it('should accept options', () => {
      const d = new HarmonyDevice('dev-1', {
        hdcPath: '/custom/hdc',
        autoDismissKeyboard: true,
        keyboardDismissStrategy: 'esc-first',
      });
      expect(d).toBeDefined();
      expect(d.options?.hdcPath).toBe('/custom/hdc');
      expect(d.options?.autoDismissKeyboard).toBe(true);
      expect(d.options?.keyboardDismissStrategy).toBe('esc-first');
    });
  });

  describe('describe', () => {
    it('should return deviceId before connect', () => {
      expect(device.describe()).toBe('DeviceId: test-device-id');
    });

    it('should return full description after connect', async () => {
      await device.connect();
      expect(device.describe()).toBe(
        'DeviceId: test-device-id\nScreenSize: 1216x2688',
      );
    });
  });

  describe('connect / getHdc', () => {
    it('should initialize HDC and cache screen size', async () => {
      const hdc = await device.connect();
      expect(hdc).toBeDefined();
      expect(mockHdc.getScreenInfo).toHaveBeenCalledTimes(1);
    });

    it('should return cached HDC on subsequent calls', async () => {
      const hdc1 = await device.connect();
      const hdc2 = await device.connect();
      expect(hdc1).toBe(hdc2);
      expect(mockHdc.getScreenInfo).toHaveBeenCalledTimes(1);
    });

    it('should throw after device is destroyed', async () => {
      await device.connect();
      await device.destroy();
      await expect(device.connect()).rejects.toThrow('has been destroyed');
    });

    it('should throw if getScreenInfo fails', async () => {
      mockHdc.getScreenInfo.mockRejectedValueOnce(
        new Error('connection refused'),
      );
      await expect(device.connect()).rejects.toThrow(
        'Unable to connect to device',
      );
    });

    it('shares a failed probe and retries on the next connect', async () => {
      mockHdc.getScreenInfo.mockRejectedValueOnce(new Error('not ready'));
      const attempts = await Promise.allSettled([
        device.connect(),
        device.connect(),
      ]);
      expect(attempts.map((result) => result.status)).toEqual([
        'rejected',
        'rejected',
      ]);
      await device.connect();
      expect(mockHdc.getScreenInfo).toHaveBeenCalledTimes(2);
    });

    it('drops a late probe result after destroy', async () => {
      let finish!: (size: { width: number; height: number }) => void;
      mockHdc.getScreenInfo.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      const connecting = device.connect();
      await Promise.resolve();
      await device.destroy();
      finish({ width: 20, height: 10 });
      await expect(connecting).rejects.toThrow('destroyed');
      expect(device.describe()).toBe('DeviceId: test-device-id');
    });

    it('should deduplicate concurrent connect calls', async () => {
      const [hdc1, hdc2] = await Promise.all([
        device.connect(),
        device.connect(),
      ]);
      expect(hdc1).toBe(hdc2);
      expect(mockHdc.getScreenInfo).toHaveBeenCalledTimes(1);
    });
  });

  describe('destroy', () => {
    it('should clear internal state', async () => {
      await device.connect();
      await device.destroy();
      await expect(device.connect()).rejects.toThrow('has been destroyed');
    });

    it('should be idempotent', async () => {
      await device.destroy();
      await device.destroy();
    });
  });

  describe('size', () => {
    it('should return screen size', async () => {
      await device.connect();
      const size = await device.size();
      expect(size).toEqual({ width: 1216, height: 2688 });
    });

    it('uses the active screenshot viewport on the first observation', async () => {
      rs.mocked(imageInfoOfBuffer).mockResolvedValueOnce({
        width: 1008,
        height: 2232,
      } as Awaited<ReturnType<typeof imageInfoOfBuffer>>);
      await device.connect();
      expect((await device.captureScreenshotWithSize()).size).toEqual({
        width: 1008,
        height: 2232,
      });
      expect(mockHdc.screenshot).toHaveBeenCalledTimes(1);
    });

    it('refreshes folded, expanded and rotated sizes once per observation', async () => {
      for (const viewport of [
        { width: 1008, height: 2232 },
        { width: 2232, height: 3184 },
        { width: 3184, height: 2232 },
      ]) {
        rs.mocked(imageInfoOfBuffer).mockResolvedValueOnce(
          viewport as Awaited<ReturnType<typeof imageInfoOfBuffer>>,
        );
        const calls = mockHdc.screenshot.mock.calls.length;
        expect((await device.captureScreenshotWithSize()).size).toEqual(
          viewport,
        );
        expect(mockHdc.screenshot).toHaveBeenCalledTimes(calls + 1);
      }
    });

    it('captures a fresh standalone screenshot after independent size requests', async () => {
      await device.size();
      rs.mocked(imageInfoOfBuffer).mockResolvedValueOnce({
        width: 2232,
        height: 1008,
      } as Awaited<ReturnType<typeof imageInfoOfBuffer>>);
      expect(await device.size()).toEqual({ width: 2232, height: 1008 });
      await device.screenshotBase64();
      expect(mockHdc.screenshot).toHaveBeenCalledTimes(3);
    });

    it('does not return a stale paired screenshot after a device action', async () => {
      await device.size();
      await device.inputPrimitives.pointer.tap({ x: 100, y: 200 });
      await device.screenshotBase64();
      expect(mockHdc.screenshot).toHaveBeenCalledTimes(2);
    });

    it('updates cached screen dimensions after a standalone screenshot', async () => {
      await device.connect();
      rs.mocked(imageInfoOfBuffer).mockResolvedValueOnce({
        width: 1008,
        height: 2232,
      } as Awaited<ReturnType<typeof imageInfoOfBuffer>>);
      await device.screenshotBase64();
      expect(await device.getScreenSize()).toEqual({
        width: 1008,
        height: 2232,
      });
    });

    it('rejects invalid screenshot dimensions instead of using panel dimensions', async () => {
      rs.mocked(imageInfoOfBuffer).mockResolvedValueOnce({
        width: 0,
        height: 2232,
      } as Awaited<ReturnType<typeof imageInfoOfBuffer>>);
      await expect(device.size()).rejects.toThrow(
        'Invalid screenshot dimensions',
      );
    });

    it('should warn when deprecated screenshotResizeScale is used', () => {
      const warnSpy = rs.spyOn(console, 'warn').mockImplementation(() => {});
      const d = new HarmonyDevice('dev', { screenshotResizeScale: 0.5 });
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('screenshotResizeScale is deprecated'),
      );
      warnSpy.mockRestore();
    });

    it('should ignore deprecated screenshotResizeScale in size()', async () => {
      const warnSpy = rs.spyOn(console, 'warn').mockImplementation(() => {});
      const d = new HarmonyDevice('dev', { screenshotResizeScale: 0.5 });
      await d.connect();
      const size = await d.size();
      // size() should return raw physical size, ignoring screenshotResizeScale
      expect(size).toEqual({ width: 1216, height: 2688 });
      await d.destroy();
      warnSpy.mockRestore();
    });
  });

  describe('tap', () => {
    it('should call hdc.click', async () => {
      await device.connect();
      await device.inputPrimitives.pointer.tap({ x: 100, y: 200 });
      expect(mockHdc.click).toHaveBeenCalledWith(100, 200);
    });

    it('should track lastTapPosition', async () => {
      await device.connect();
      await device.inputPrimitives.pointer.tap({ x: 300, y: 400 });
      // Verify by inputText fallback using lastTapPosition
      await device.inputPrimitives.keyboard.typeText('test');
      expect(mockHdc.inputText).toHaveBeenCalledWith(300, 400, 'test');
    });
  });

  describe('doubleTap', () => {
    it('should call hdc.doubleClick', async () => {
      await device.connect();
      await device.inputPrimitives.pointer.doubleClick({ x: 150, y: 300 });
      expect(mockHdc.doubleClick).toHaveBeenCalledWith(150, 300);
    });
  });

  describe('longPress', () => {
    it('should call hdc.longClick', async () => {
      await device.connect();
      await device.inputPrimitives.pointer.longPress({ x: 200, y: 400 });
      expect(mockHdc.longClick).toHaveBeenCalledWith(200, 400);
    });
  });

  describe('swipe', () => {
    it('should pass the converted speed to HDC for every repeat', async () => {
      await device.connect();
      await device.inputPrimitives.touch.swipe(
        { x: 0, y: 0 },
        { x: 300, y: 0 },
        { duration: 300, repeat: 2 },
      );

      expect(mockHdc.swipe).toHaveBeenCalledTimes(2);
      expect(mockHdc.swipe).toHaveBeenNthCalledWith(1, 0, 0, 300, 0, 1000);
      expect(mockHdc.swipe).toHaveBeenNthCalledWith(2, 0, 0, 300, 0, 1000);
    });
  });

  describe('inputText', () => {
    beforeEach(async () => {
      await device.connect();
    });

    it('should do nothing for empty text', async () => {
      await device.inputPrimitives.keyboard.typeText('');
      expect(mockHdc.inputText).not.toHaveBeenCalled();
    });

    it('should use element center when element is provided', async () => {
      const element = { center: [500, 600] as [number, number] } as any;
      await device.inputPrimitives.keyboard.typeText('hello', {
        target: element,
        replace: false,
      });
      expect(mockHdc.inputText).toHaveBeenCalledWith(500, 600, 'hello');
    });

    it('forces one HDC call per Unicode character for sequential input', async () => {
      device.options = {
        ...device.options,
        inputStrategy: 'sequential',
      };
      await device.inputPrimitives.keyboard.typeText('A😀B', {
        replace: false,
        autoDismissKeyboard: false,
      });

      expect(mockHdc.inputText.mock.calls).toEqual([
        [608, 1344, 'A'],
        [608, 1344, '😀'],
        [608, 1344, 'B'],
      ]);
    });

    it('rejects bulk input when the device has a positive keyboard delay', async () => {
      const delayedDevice = new HarmonyDevice('delayed-device', {
        keyboardTypeDelay: 10,
        autoDismissKeyboard: false,
      });
      await delayedDevice.connect();

      await expect(
        delayedDevice.inputPrimitives.keyboard.typeText('hello', {
          inputStrategy: 'bulk',
          target: { center: [10, 20] },
        }),
      ).rejects.toThrow(
        'inputStrategy "bulk" requires keyboardTypeDelay to be omitted or set to 0; use inputStrategy "sequential" for delayed input',
      );
      expect(mockHdc.clearTextField).not.toHaveBeenCalled();
      await delayedDevice.destroy();
    });

    it('should use lastTapPosition when no element', async () => {
      await device.inputPrimitives.pointer.tap({ x: 300, y: 400 });
      mockHdc.inputText.mockClear();
      await device.inputPrimitives.keyboard.typeText('world');
      expect(mockHdc.inputText).toHaveBeenCalledWith(300, 400, 'world');
    });

    it('should fallback to screen center when no element or lastTap', async () => {
      await device.inputPrimitives.keyboard.typeText('test');
      // screen center: 1216/2=608, 2688/2=1344
      expect(mockHdc.inputText).toHaveBeenCalledWith(608, 1344, 'test');
    });

    it('should click+clearTextField before inputText when shouldReplace is true', async () => {
      const element = { center: [100, 200] as [number, number] } as any;
      await device.inputPrimitives.keyboard.typeText('new text', {
        target: element,
        replace: true,
      });

      // 1. click to focus
      expect(mockHdc.click).toHaveBeenCalledWith(100, 200);
      // 2. clearTextField to select and delete existing content
      expect(mockHdc.clearTextField).toHaveBeenCalledWith();
      // 3. actual inputText
      expect(mockHdc.inputText).toHaveBeenCalledWith(100, 200, 'new text');
    });

    it('should NOT use sentinel pattern when shouldReplace is false', async () => {
      const element = { center: [100, 200] as [number, number] } as any;
      await device.inputPrimitives.keyboard.typeText('append text', {
        target: element,
        replace: false,
      });

      expect(mockHdc.inputText).toHaveBeenCalledTimes(1);
      expect(mockHdc.inputText).toHaveBeenCalledWith(100, 200, 'append text');
      expect(mockHdc.click).not.toHaveBeenCalled();
      expect(mockHdc.clearTextField).not.toHaveBeenCalled();
    });

    it('should NOT use sentinel pattern when shouldReplace is undefined', async () => {
      const element = { center: [100, 200] as [number, number] } as any;
      await device.inputPrimitives.keyboard.typeText('text', {
        target: element,
        replace: false,
      });

      expect(mockHdc.inputText).toHaveBeenCalledTimes(1);
      expect(mockHdc.click).not.toHaveBeenCalled();
      expect(mockHdc.clearTextField).not.toHaveBeenCalled();
    });

    it('should dismiss keyboard when autoDismissKeyboard is true', async () => {
      const d = new HarmonyDevice('dev', { autoDismissKeyboard: true });
      await d.connect();
      const element = { center: [100, 200] as [number, number] } as any;
      await d.inputPrimitives.keyboard.typeText('hi', {
        target: element,
        replace: false,
      });

      expect(mockHdc.keyEvent).toHaveBeenCalledWith('2070');
      await d.destroy();
    });

    it('should dismiss keyboard by default with esc-first strategy', async () => {
      const element = { center: [100, 200] as [number, number] } as any;
      await device.inputPrimitives.keyboard.typeText('hi', {
        target: element,
        replace: false,
      });
      expect(mockHdc.keyEvent).toHaveBeenCalledWith('2070');
    });

    it('should use back-first strategy when specified on device options', async () => {
      const d = new HarmonyDevice('dev', {
        autoDismissKeyboard: true,
        keyboardDismissStrategy: 'back-first',
      });
      await d.connect();
      const element = { center: [100, 200] as [number, number] } as any;
      await d.inputPrimitives.keyboard.typeText('hi', {
        target: element,
        replace: false,
      });

      expect(mockHdc.keyEvent).toHaveBeenCalledWith('Back');
      await d.destroy();
    });

    it('should respect keyboardDismissStrategy passed to typeText', async () => {
      const d = new HarmonyDevice('dev', {
        autoDismissKeyboard: true,
        keyboardDismissStrategy: 'esc-first',
      });
      await d.connect();

      await d.inputPrimitives.keyboard.typeText('hi', {
        replace: false,
        keyboardDismissStrategy: 'back-first',
      } as HarmonyDeviceInputOpt & { replace: false });

      expect(mockHdc.inputText).toHaveBeenCalledWith(608, 1344, 'hi');
      expect(mockHdc.keyEvent).toHaveBeenCalledWith('Back');
      await d.destroy();
    });

    it('should respect autoDismissKeyboard passed to Input action', async () => {
      const d = new HarmonyDevice('dev', { autoDismissKeyboard: true });
      const inputAction = d
        .actionSpace()
        .find((action) => action.name === 'Input') as any;
      const param = inputAction.paramSchema.parse({
        value: 'hi',
        autoDismissKeyboard: false,
      });

      await inputAction.call(param);

      expect(mockHdc.inputText).toHaveBeenCalledWith(608, 1344, 'hi');
      expect(mockHdc.keyEvent).not.toHaveBeenCalled();
      await d.destroy();
    });

    it('should dismiss keyboard by default from the Input action', async () => {
      const inputAction = device
        .actionSpace()
        .find((action) => action.name === 'Input') as any;
      const param = inputAction.paramSchema.parse({ value: 'hi' });

      await inputAction.call(param);

      expect(mockHdc.inputText).toHaveBeenCalledWith(608, 1344, 'hi');
      expect(mockHdc.keyEvent).toHaveBeenCalledWith('2070');
    });
  });

  describe('clearInput', () => {
    it('should call clearTextField to select and delete text', async () => {
      await device.connect();
      await device.clearInput();
      expect(mockHdc.clearTextField).toHaveBeenCalledWith();
    });

    it('should click element before clearing when element is provided', async () => {
      await device.connect();
      const element = { center: [100, 200] as [number, number] } as any;
      await device.clearInput(element);
      expect(mockHdc.click).toHaveBeenCalledWith(100, 200);
      expect(mockHdc.clearTextField).toHaveBeenCalledWith();
    });
  });

  describe('keyboard validation', () => {
    it('should reject an unsupported key before connecting to HDC', async () => {
      await expect(
        device.inputPrimitives.keyboard.keyboardPress('not-a-key'),
      ).rejects.toThrow('Unsupported HarmonyOS keyboardPress key: "not-a-key"');
      expect(mockHdc.getScreenInfo).not.toHaveBeenCalled();
      expect(mockHdc.keyEvent).not.toHaveBeenCalled();
    });

    it.each(['?', 'KeyA', 'Digit1', 'F5', '2210', '中文'])(
      'should reject unsupported key %j before connecting to HDC',
      async (key) => {
        await expect(
          device.inputPrimitives.keyboard.keyboardPress(key),
        ).rejects.toThrow(
          `Unsupported HarmonyOS keyboardPress key: ${JSON.stringify(key)}`,
        );
        expect(mockHdc.getScreenInfo).not.toHaveBeenCalled();
        expect(mockHdc.keyEvent).not.toHaveBeenCalled();
      },
    );

    it('should reject key combinations before connecting to HDC', async () => {
      await expect(
        device.inputPrimitives.keyboard.keyboardPress('Control+A'),
      ).rejects.toThrow(
        'HarmonyOS keyboardPress does not support key combinations: "Control+A"',
      );
      expect(mockHdc.getScreenInfo).not.toHaveBeenCalled();
      expect(mockHdc.keyEvent).not.toHaveBeenCalled();
    });
  });

  describe('keyboardPress', () => {
    beforeEach(async () => {
      await device.connect();
    });

    it.each([
      ['Enter', '2054'],
      ['Home', 'Home'],
      ['A', '2017'],
      ['a', '2017'],
      ['1', '2001'],
      ['Back', 'Back'],
      ['Power', 'Power'],
    ])('should map %s to keycode %s', async (key, code) => {
      await device.inputPrimitives.keyboard.keyboardPress(key);
      expect(mockHdc.keyEvent).toHaveBeenCalledWith(code);
    });
  });

  describe('back / home / recentApps / hideKeyboard', () => {
    beforeEach(async () => {
      await device.connect();
    });

    it('should send Back key', async () => {
      await device.back();
      expect(mockHdc.keyEvent).toHaveBeenCalledWith('Back');
    });

    it('should send Home key', async () => {
      await device.home();
      expect(mockHdc.keyEvent).toHaveBeenCalledWith('Home');
    });

    it('should send the API 18+ Recent keycode', async () => {
      await device.recentApps();
      expect(mockHdc.keyEvent).toHaveBeenCalledWith('10011');
    });

    it('should send Escape key for hideKeyboard by default', async () => {
      await device.hideKeyboard();
      expect(mockHdc.keyEvent).toHaveBeenCalledWith('2070');
    });

    it('should send Back key for hideKeyboard when back-first is specified', async () => {
      await device.hideKeyboard({ keyboardDismissStrategy: 'back-first' });
      expect(mockHdc.keyEvent).toHaveBeenCalledWith('Back');
    });
  });

  describe('launch', () => {
    beforeEach(async () => {
      await device.connect();
    });

    it('should use aa start -U for http URLs', async () => {
      await device.launch('https://example.com');
      expect(mockHdc.shell).toHaveBeenCalledWith(
        'aa start -U https://example.com',
      );
      expect(device.uri).toBe('https://example.com');
    });

    it('should use aa start -U for https URLs', async () => {
      await device.launch('http://localhost:3000');
      expect(mockHdc.shell).toHaveBeenCalledWith(
        'aa start -U http://localhost:3000',
      );
    });

    it('should use aa start -U for custom scheme URIs', async () => {
      await device.launch('myapp://page');
      expect(mockHdc.shell).toHaveBeenCalledWith('aa start -U myapp://page');
    });

    it('should not replace a direct URI with an app name mapping', async () => {
      device.setAppNameMapping({
        'myapp://page': 'com.example.app/MainAbility',
      });
      await device.launch('myapp://page');
      expect(mockHdc.shell).toHaveBeenCalledWith('aa start -U myapp://page');
      expect(mockHdc.startAbility).not.toHaveBeenCalled();
    });

    it('should use startAbility for bundleName/abilityName format', async () => {
      await device.launch('com.example.app/MainAbility');
      expect(mockHdc.startAbility).toHaveBeenCalledWith(
        'com.example.app',
        'MainAbility',
      );
    });

    it('should launch a plain bundle name through HDC bundle resolution', async () => {
      await device.launch('com.example.app');

      expect(mockHdc.launchBundle).toHaveBeenCalledWith('com.example.app');
    });

    it('should throw with descriptive error on launch failure', async () => {
      mockHdc.shell.mockRejectedValueOnce(new Error('app not found'));
      await expect(device.launch('https://bad.url')).rejects.toThrow(
        'Failed to launch https://bad.url',
      );
    });

    it('should return device instance for chaining', async () => {
      const result = await device.launch('com.example.app');
      expect(result).toBe(device);
    });
  });

  describe('terminate', () => {
    beforeEach(async () => {
      await device.connect();
    });

    it('should force-stop app by bundle name', async () => {
      await device.terminate('com.example.app');
      expect(mockHdc.forceStop).toHaveBeenCalledWith('com.example.app');
    });

    it('should use bundle part when uri contains slash', async () => {
      await device.terminate('com.example.app/MainAbility');
      expect(mockHdc.forceStop).toHaveBeenCalledWith('com.example.app');
    });

    it('should resolve app name mapping before force-stop', async () => {
      device.setAppNameMapping({
        music: 'com.huawei.hmsapp.music',
      });
      await device.terminate('Music');
      expect(mockHdc.forceStop).toHaveBeenCalledWith('com.huawei.hmsapp.music');
    });

    it('should use only the bundle part of a mapped bundle/ability target', async () => {
      device.setAppNameMapping({
        Video: 'com.example.video/PhoneAbility',
      });
      await device.terminate('Video');
      expect(mockHdc.forceStop).toHaveBeenCalledWith('com.example.video');
    });

    it('should resolve the mapped bundle part of an explicit ability target', async () => {
      device.setAppNameMapping({
        Video: 'com.example.video/PhoneAbility',
      });
      await device.terminate('video/MainAbility');
      expect(mockHdc.forceStop).toHaveBeenCalledWith('com.example.video');
    });

    it('should throw on terminate failure', async () => {
      mockHdc.forceStop.mockRejectedValueOnce(new Error('force-stop failed'));
      await expect(device.terminate('com.bad.app')).rejects.toThrow(
        'Failed to terminate com.bad.app',
      );
    });
  });

  describe('scroll', () => {
    beforeEach(async () => {
      mockHdc.getScreenInfo.mockResolvedValue({ width: 1200, height: 2400 });
      device = new HarmonyDevice('test-device-id');
      await device.connect();
    });

    it('should throw if both deltas are zero', async () => {
      await expect(device.scroll(0, 0)).rejects.toThrow(
        'Scroll distance cannot be zero',
      );
    });

    it('should calculate fling for scroll down (positive deltaY)', async () => {
      await device.scroll(0, 500);
      // Positive delta starts near the bottom and moves the finger upward.
      expect(mockHdc.fling).toHaveBeenCalledWith(600, 1800, 600, 1300, 2000);
    });

    it('should calculate fling for scroll up (negative deltaY)', async () => {
      await device.scroll(0, -500);
      // Negative delta starts near the top and moves the finger downward.
      expect(mockHdc.fling).toHaveBeenCalledWith(600, 600, 600, 1100, 2000);
    });

    it('should accept custom speed', async () => {
      await device.scroll(0, 500, 1000);
      expect(mockHdc.fling).toHaveBeenCalledWith(600, 1800, 600, 1300, 1000);
    });

    it('should clamp endpoint to screen edge margin', async () => {
      // Oversized travel ends at the edge margin.
      await device.scroll(0, 9999);
      expect(mockHdc.fling).toHaveBeenCalledWith(600, 1800, 600, 50, 2000);
    });
  });

  describe('default scroll coverage', () => {
    it.each([
      ['down', 1200, 2400, [600, 2040, 600, 360, 1680]],
      ['up', 1200, 2400, [600, 360, 600, 2040, 1680]],
      ['right', 1200, 2400, [1020, 1200, 180, 1200, 840]],
      ['left', 1200, 2400, [180, 1200, 1020, 1200, 840]],
      ['down', 2400, 1200, [1200, 1020, 1200, 180, 840]],
      ['up', 2400, 1200, [1200, 180, 1200, 1020, 840]],
      ['right', 2400, 1200, [2040, 600, 360, 600, 1680]],
      ['left', 2400, 1200, [360, 600, 2040, 600, 1680]],
    ] as const)(
      '%s uses the central 70% on %ix%i',
      async (direction, width, height, expected) => {
        mockHdc.getScreenInfo.mockResolvedValue({ width, height });
        await device.connect();
        const action = device
          .actionSpace()
          .find((item) => item.name === 'Scroll')!;
        await action.call({ direction, scrollType: 'singleAction' }, {
          task: {},
          skipDefaultWait: true,
        } as ExecutorContext);
        expect(mockHdc.fling).toHaveBeenCalledExactlyOnceWith(...expected);
      },
    );

    it('keeps a located start and clamps travel at the screen margin', async () => {
      mockHdc.getScreenInfo.mockResolvedValue({ width: 1200, height: 2400 });
      await device.connect();
      await device.scrollDown(undefined, { left: 400, top: 1000 });
      expect(mockHdc.fling).toHaveBeenCalledExactlyOnceWith(
        400,
        1000,
        400,
        50,
        2000,
      );
    });
  });

  describe('scrollDown / scrollUp', () => {
    beforeEach(async () => {
      mockHdc.getScreenInfo.mockResolvedValue({ width: 1200, height: 2400 });
      device = new HarmonyDevice('test-device-id');
      await device.connect();
    });

    it.each([
      ['scrollDown', 600, 25],
      ['scrollDown', 600, 50],
      ['scrollUp', 600, 2375],
      ['scrollUp', 600, 2350],
      ['scrollRight', 25, 1200],
      ['scrollLeft', 1175, 1200],
      ['scrollUntilBottom', 600, 25],
      ['scrollUntilTop', 600, 2375],
      ['scrollUntilLeft', 1175, 1200],
      ['scrollUntilRight', 25, 1200],
    ] as const)(
      'rejects %s from (%s, %s) without reversing or sending an empty fling',
      async (method, left, top) => {
        const action = method.startsWith('scrollUntil')
          ? (
              device[method] as (point: {
                left: number;
                top: number;
              }) => Promise<void>
            ).call(device, { left, top })
          : (
              device[method] as (
                distance: number,
                point: { left: number; top: number },
              ) => Promise<void>
            ).call(device, 100, { left, top });
        await expect(action).rejects.toThrow('No space');
        expect(mockHdc.fling).not.toHaveBeenCalled();
      },
    );

    it.each([Number.NaN, Number.POSITIVE_INFINITY, -1, 1200])(
      'rejects invalid horizontal origin %s for vertical scrolling',
      async (left) => {
        await expect(
          device.scrollDown(100, { left, top: 1200 }),
        ).rejects.toThrow('origin');
        await expect(
          device.scrollUntilBottom({ left, top: 1200 }),
        ).rejects.toThrow('origin');
        expect(mockHdc.fling).not.toHaveBeenCalled();
      },
    );

    it('scrollDown with startPoint should fling from point upward', async () => {
      await device.scrollDown(500, { left: 600, top: 1200 });
      // endY = max(0, 1200-500) = 700
      expect(mockHdc.fling).toHaveBeenCalledWith(600, 1200, 600, 700, 2000);
    });

    it('scrollDown without startPoint should call scroll', async () => {
      await device.scrollDown(500);
      // delegates to scroll(0, 500) -> fling(600, 1800, 600, 1300, 2000)
      expect(mockHdc.fling).toHaveBeenCalled();
    });

    it('scrollDown without distance uses the central 70%', async () => {
      await device.scrollDown();
      expect(mockHdc.fling).toHaveBeenCalledWith(600, 2040, 600, 360, 1680);
    });

    it('scrollUp with startPoint should fling from point downward', async () => {
      await device.scrollUp(500, { left: 600, top: 1200 });
      // endY = min(2400, 1200+500) = 1700
      expect(mockHdc.fling).toHaveBeenCalledWith(600, 1200, 600, 1700, 2000);
    });
  });

  describe('scrollLeft / scrollRight', () => {
    beforeEach(async () => {
      mockHdc.getScreenInfo.mockResolvedValue({ width: 1200, height: 2400 });
      device = new HarmonyDevice('test-device-id');
      await device.connect();
    });

    it('scrollLeft with startPoint should fling right', async () => {
      await device.scrollLeft(400, { left: 600, top: 1200 });
      // endX = min(1200, 600+400) = 1000
      expect(mockHdc.fling).toHaveBeenCalledWith(600, 1200, 1000, 1200, 2000);
    });

    it('scrollRight with startPoint should fling left', async () => {
      await device.scrollRight(400, { left: 600, top: 1200 });
      // endX = max(0, 600-400) = 200
      expect(mockHdc.fling).toHaveBeenCalledWith(600, 1200, 200, 1200, 2000);
    });
  });

  describe('scrollUntil*', () => {
    beforeEach(async () => {
      mockHdc.getScreenInfo.mockResolvedValue({ width: 1200, height: 2400 });
      device = new HarmonyDevice('test-device-id');
      await device.connect();
    });

    it('scrollUntilTop with startPoint should fling multiple times', async () => {
      await device.scrollUntilTop({ left: 600, top: 1200 });
      expect(mockHdc.fling).toHaveBeenCalledTimes(10);
      // fling toward bottom of screen (height=2400 - margin=50 = 2350)
      expect(mockHdc.fling).toHaveBeenCalledWith(600, 1200, 600, 2350, 2000);
    });

    it('scrollUntilBottom with startPoint should fling multiple times', async () => {
      await device.scrollUntilBottom({ left: 600, top: 1200 });
      expect(mockHdc.fling).toHaveBeenCalledTimes(10);
      // fling toward top of screen (margin=50)
      expect(mockHdc.fling).toHaveBeenCalledWith(600, 1200, 600, 50, 2000);
    });

    it.each([
      ['scrollUntilTop', [600, 600, 600, 2350, 2000]],
      ['scrollUntilBottom', [600, 1800, 600, 50, 2000]],
      ['scrollUntilLeft', [300, 1200, 1150, 1200, 2000]],
      ['scrollUntilRight', [900, 1200, 50, 1200, 2000]],
    ] as const)(
      '%s repeats the corrected boundary gesture',
      async (method, expected) => {
        await device[method]();
        expect(mockHdc.fling).toHaveBeenCalledTimes(10);
        for (const call of mockHdc.fling.mock.calls)
          expect(call).toEqual(expected);
      },
    );

    it('scrollUntilLeft with startPoint should fling multiple times', async () => {
      await device.scrollUntilLeft({ left: 600, top: 1200 });
      expect(mockHdc.fling).toHaveBeenCalledTimes(10);
      expect(mockHdc.fling).toHaveBeenCalledWith(600, 1200, 1150, 1200, 2000);
    });

    it('scrollUntilRight with startPoint should fling multiple times', async () => {
      await device.scrollUntilRight({ left: 600, top: 1200 });
      expect(mockHdc.fling).toHaveBeenCalledTimes(10);
      expect(mockHdc.fling).toHaveBeenCalledWith(600, 1200, 50, 1200, 2000);
    });
  });

  describe('getDeviceLocalTimeString', () => {
    beforeEach(async () => {
      await device.connect();
    });

    it('should return device-local time with the default format', async () => {
      mockHdc.shell.mockResolvedValueOnce('2023-10-15T15:37:02\n');

      const result = await device.getDeviceLocalTimeString();

      expect(mockHdc.shell).toHaveBeenCalledWith('date +%Y-%m-%dT%H:%M:%S');
      expect(result).toBe('2023-10-15 15:37:02 (YYYY-MM-DD HH:mm:ss)');
    });

    it('should apply custom format tokens to device-local time', async () => {
      mockHdc.shell.mockResolvedValueOnce('2023-10-15T15:37:02');

      const result = await device.getDeviceLocalTimeString('HH:mm');

      expect(result).toBe('15:37 (HH:mm)');
    });

    it('should throw on invalid device-local time format', async () => {
      mockHdc.shell.mockResolvedValueOnce('not-a-time\n');

      await expect(device.getDeviceLocalTimeString()).rejects.toThrow(
        'Failed to get device local time',
      );
    });
  });

  describe('screenshotBase64', () => {
    it('should take screenshot and return base64', async () => {
      await device.connect();
      const result = await device.screenshotBase64();
      const bytes = Buffer.from('fake-image-data');
      expect(imageInfoOfBuffer).toHaveBeenCalledWith(bytes);
      expect(result).toBe(`data:image/jpeg;base64,${bytes.toString('base64')}`);
      expect(mockHdc.screenshot).toHaveBeenCalled();
      expect(mockHdc.fileRecv).toHaveBeenCalled();
    });
  });

  describe('actionSpace', () => {
    it('should return all expected actions', () => {
      const actions = device.actionSpace();
      const actionNames = actions.map((a: any) => a.name);

      expect(actionNames).toContain('Tap');
      expect(actionNames).toContain('DoubleClick');
      expect(actionNames).toContain('Input');
      expect(actionNames).toContain('Scroll');
      expect(actionNames).toContain('DragAndDrop');
      expect(actionNames).toContain('Swipe');
      expect(actionNames).toContain('KeyboardPress');
      expect(actionNames).toContain('CursorMove');
      expect(actionNames).toContain('LongPress');
      expect(actionNames).toContain('ClearInput');
      expect(actionNames).toContain('RunHdcShell');
      expect(actionNames).toContain('Launch');
      expect(actionNames).toContain('HarmonyBackButton');
      expect(actionNames).toContain('HarmonyHomeButton');
      expect(actionNames).toContain('HarmonyRecentAppsButton');
    });

    it('should include custom actions', () => {
      const customAction = {
        name: 'CustomAction',
        description: 'A custom test action',
        call: rs.fn(),
      };
      const d = new HarmonyDevice('dev', { customActions: [customAction] });
      const actionNames = d.actionSpace().map((a: any) => a.name);
      expect(actionNames).toContain('CustomAction');
    });

    it('should return 16 default actions + platform actions', () => {
      const actions = device.actionSpace();
      expect(actions.length).toBe(16);
    });
  });

  describe('setAppNameMapping', () => {
    it('should store mapping and resolve on launch', async () => {
      await device.connect();
      device.setAppNameMapping({
        browser: 'com.huawei.hmos.browser',
      });
      await device.launch('Browser');
      expect(mockHdc.launchBundle).toHaveBeenCalledWith(
        'com.huawei.hmos.browser',
      );
    });

    it('should start an explicit ability from app name mapping', async () => {
      await device.connect();
      device.setAppNameMapping({
        'Video App': 'com.example.video/PhoneAbility',
      });
      await device.launch('video-app');
      expect(mockHdc.startAbility).toHaveBeenCalledWith(
        'com.example.video',
        'PhoneAbility',
      );
      expect(mockHdc.launchBundle).not.toHaveBeenCalled();
    });

    it('should fall back to original name if not in mapping', async () => {
      await device.connect();
      device.setAppNameMapping({});
      await device.launch('com.unknown.app');
      expect(mockHdc.launchBundle).toHaveBeenCalledWith('com.unknown.app');
    });
  });

  describe('getScreenSize', () => {
    it('should return cached size after connect', async () => {
      await device.connect();
      const size1 = await device.getScreenSize();
      const size2 = await device.getScreenSize();
      expect(size1).toEqual({ width: 1216, height: 2688 });
      expect(size2).toEqual({ width: 1216, height: 2688 });
      // Only called once during connect
      expect(mockHdc.getScreenInfo).toHaveBeenCalledTimes(1);
    });
  });

  // Cross-platform contract for https://github.com/web-infra-dev/midscene/issues/2313:
  // Launch/Terminate on every mobile platform must expose the SAME `uri` field.
  describe('Launch/Terminate action schema contract', () => {
    it('Launch paramSchema is a ZodObject with a `uri: ZodString` field', () => {
      const launchAction = device
        .actionSpace()
        .find((action) => action.name === 'Launch');
      expect(launchAction).toBeDefined();
      expect((launchAction!.paramSchema as any)?._def?.typeName).toBe(
        'ZodObject',
      );
      expect(
        (launchAction!.paramSchema as any).shape?.uri?._def?.typeName,
      ).toBe('ZodString');
    });

    it('Terminate paramSchema is a ZodObject with a `uri: ZodString` field', () => {
      const terminateAction = device
        .actionSpace()
        .find((action) => action.name === 'Terminate');
      expect(terminateAction).toBeDefined();
      expect((terminateAction!.paramSchema as any)?._def?.typeName).toBe(
        'ZodObject',
      );
      expect(
        (terminateAction!.paramSchema as any).shape?.uri?._def?.typeName,
      ).toBe('ZodString');
    });
  });
});
