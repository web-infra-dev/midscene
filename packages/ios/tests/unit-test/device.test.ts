import type { DeviceAction, ExecutorContext } from '@midscene/core';
import * as CoreUtils from '@midscene/core/utils';
import { DEFAULT_WDA_PORT } from '@midscene/shared/constants';
import { WDAManager } from '@midscene/webdriver';
import { afterEach, beforeEach, describe, expect, it, rs } from '@rstest/core';
import { IOSDevice } from '../../src/device';
import { InputFocusUnavailableError } from '../../src/input-focus';
import { IOSWebDriverClient } from '../../src/ios-webdriver-client';

// Mock dependencies
rs.mock('../../src/utils');
rs.mock('../../src/ios-webdriver-client');
rs.mock('@midscene/webdriver');

const mockExecutorContext = { task: {} } as ExecutorContext;
const getInternalTextInput = (target: IOSDevice) =>
  target as unknown as {
    typeText(text: string): Promise<void>;
  };

describe('IOSDevice', () => {
  let device: IOSDevice;
  let mockWdaClient: any;

  const MockedWdaClient = rs.mocked(IOSWebDriverClient);
  const MockedWdaManager = rs.mocked(WDAManager);

  beforeEach(async () => {
    // Setup mock WDA client
    mockWdaClient = {
      createSession: rs
        .fn()
        .mockResolvedValue({ sessionId: 'test-session-id' }),
      setupExistingSession: rs.fn().mockResolvedValue(undefined),
      deleteSession: rs.fn().mockResolvedValue(undefined),
      selectDisplay: rs.fn(),
      setDefaultActiveApplication: rs.fn(),
      getDisplaySize: rs.fn(async () => ({
        ...(await mockWdaClient.getWindowSize()),
        scale: 2,
      })),
      getWindowSize: rs.fn().mockResolvedValue({ width: 375, height: 812 }),
      takeScreenshot: rs.fn().mockResolvedValue('base64-screenshot'),
      tap: rs.fn().mockResolvedValue(undefined),
      doubleTap: rs.fn().mockResolvedValue(undefined),
      tripleTap: rs.fn().mockResolvedValue(undefined),
      longPress: rs.fn().mockResolvedValue(undefined),
      swipe: rs.fn().mockResolvedValue(undefined),
      appSwitcher: rs.fn().mockResolvedValue(undefined),
      pinch: rs.fn().mockResolvedValue(undefined),
      typeText: rs.fn().mockResolvedValue(undefined),
      typeRawKeys: rs.fn().mockResolvedValue(undefined),
      waitForInputFocus: rs.fn().mockResolvedValue(undefined),
      findInputAt: rs.fn().mockResolvedValue(undefined),
      selectAllFromMenu: rs.fn().mockResolvedValue(true),
      clearActiveElement: rs.fn().mockResolvedValue(true),
      pressKey: rs.fn().mockResolvedValue(undefined),
      pressHomeButton: rs.fn().mockResolvedValue(undefined),
      launchApp: rs.fn().mockResolvedValue(undefined),
      terminateApp: rs.fn().mockResolvedValue(undefined),
      openUrl: rs.fn().mockResolvedValue(undefined),
      dismissKeyboard: rs.fn().mockResolvedValue(true),
      isKeyboardVisible: rs.fn().mockResolvedValue(true),
      makeRequest: rs.fn().mockResolvedValue(null),
      executeRequest: rs
        .fn()
        .mockResolvedValue({ value: { bundleId: 'test.app' } }),
      sessionInfo: {
        sessionId: 'test-session-id',
        capabilities: {},
      }, // Add session info for keyboard tests
    };

    // Add getDeviceInfo mock
    mockWdaClient.getDeviceInfo = rs.fn().mockResolvedValue({
      udid: 'test-device-udid',
      name: 'Test Device',
      model: 'iPhone 15',
    });

    // Add getScreenScale mock for new DPR detection
    mockWdaClient.getScreenScale = rs.fn().mockResolvedValue(2);

    MockedWdaClient.mockImplementation(() => mockWdaClient);

    // Setup mock WDA manager
    const mockWdaManager = {
      start: rs.fn().mockResolvedValue(undefined),
      stop: rs.fn().mockResolvedValue(undefined),
      isRunning: rs.fn().mockReturnValue(true),
      getPort: rs.fn().mockReturnValue(DEFAULT_WDA_PORT),
    };

    MockedWdaManager.getInstance = rs.fn().mockReturnValue(mockWdaManager);

    device = new IOSDevice({
      wdaPort: DEFAULT_WDA_PORT,
      wdaHost: 'localhost',
    });
  });

  afterEach(async () => {
    rs.clearAllMocks();
    if (device) {
      await device.destroy();
    }
  });

  describe('Scroll action distance validation', () => {
    it.each(['down', 'up', 'left', 'right'] as const)(
      'rejects invalid %s distances before sending any gesture',
      async (direction) => {
        const scroll = device
          .actionSpace()
          .find(({ name }) => name === 'Scroll')!;
        for (const distance of [
          0,
          Number.NaN,
          -1,
          Number.POSITIVE_INFINITY,
          Number.NEGATIVE_INFINITY,
        ]) {
          await expect(
            scroll.call(
              { direction, distance, locate: { center: [188, 406] } },
              mockExecutorContext,
            ),
          ).rejects.toThrow('Scroll distance must be positive and finite');
        }
        expect(mockWdaClient.swipe).not.toHaveBeenCalled();
      },
    );

    it.each([undefined, null])(
      'keeps the default scroll when distance is %s',
      async (distance) => {
        const scroll = device
          .actionSpace()
          .find(({ name }) => name === 'Scroll')!;
        await scroll.call({ direction: 'down', distance }, mockExecutorContext);
        expect(mockWdaClient.swipe).toHaveBeenCalledWith(
          188,
          690,
          188,
          122,
          1420,
        );
      },
    );
  });

  describe('scroll gesture bounds', () => {
    it.each([
      ['down', 319, 773, 319, 1, 500],
      ['up', 100, 100, 100, 811, 500],
      ['left', 100, 400, 374, 400, 500],
      ['right', 300, 400, 1, 400, 500],
    ] as const)(
      'keeps an oversized %s scroll on screen without moving its touch origin',
      async (direction, x, y, endX, endY, duration) => {
        await device.connect();
        const scroll = device
          .actionSpace()
          .find((action) => action.name === 'Scroll')!;
        await scroll.call(
          { direction, distance: 1000, locate: { center: [x, y] } },
          mockExecutorContext,
        );
        expect(mockWdaClient.swipe).toHaveBeenCalledWith(
          x,
          y,
          endX,
          endY,
          duration,
        );
      },
    );
  });

  describe('horizontal scroll timing', () => {
    it.each(['scrollRight', 'scrollLeft'] as const)(
      '%s keeps the same pace on both sides of the clipping threshold',
      async (method) => {
        mockWdaClient.getWindowSize.mockResolvedValue({
          width: 402,
          height: 874,
        });
        for (const distance of [39, 100, 199, 200, 201, 1608]) {
          await device[method](distance, { left: 201, top: 437 });
          const endX =
            method === 'scrollRight'
              ? Math.max(1, 201 - distance)
              : Math.min(401, 201 + distance);
          expect(mockWdaClient.swipe).toHaveBeenLastCalledWith(
            201,
            437,
            endX,
            437,
            500,
          );
        }
      },
    );

    it('does not accelerate an extremely short clipped path', async () => {
      await device.scrollRight(1000, { left: 40, top: 400 });
      expect(mockWdaClient.swipe).toHaveBeenCalledWith(40, 400, 1, 400, 500);
    });
  });

  describe('scroll origin validation', () => {
    it('preserves a short scroll and its chosen origin', async () => {
      await device.connect();
      await device.scrollDown(100, { left: 319, top: 773 });
      expect(mockWdaClient.swipe).toHaveBeenCalledWith(319, 773, 319, 673, 500);
    });

    it('rejects an off-screen origin instead of redirecting the gesture', async () => {
      await device.connect();
      await expect(
        device.scrollDown(100, { left: -1, top: 400 }),
      ).rejects.toThrow('origin');
      expect(mockWdaClient.swipe).not.toHaveBeenCalled();
    });

    it('does not reverse direction at the screen edge', async () => {
      await device.connect();
      await expect(
        device.scrollDown(100, { left: 100, top: 0 }),
      ).rejects.toThrow('No room');
      expect(mockWdaClient.swipe).not.toHaveBeenCalled();
    });
  });

  describe('horizontal boundary scroll origins', () => {
    it.each([
      ['scrollUntilLeft', 402, 80, 321],
      ['scrollUntilRight', 402, 322, 81],
      ['scrollUntilLeft', 874, 175, 699],
      ['scrollUntilRight', 874, 699, 175],
    ] as const)(
      '%s leaves room for a full gesture on a %i-point viewport',
      async (method, width, fromX, toX) => {
        mockWdaClient.getWindowSize.mockResolvedValue({ width, height: 900 });
        const failure = new Error('stop after first observed gesture');
        mockWdaClient.swipe.mockRejectedValue(failure);
        await expect(device[method]()).rejects.toThrow(failure);
        expect(mockWdaClient.swipe).toHaveBeenCalledExactlyOnceWith(
          fromX,
          450,
          toX,
          450,
          300,
        );
      },
    );

    it.each([
      ['scrollUntilLeft', 300, 401],
      ['scrollUntilRight', 100, 1],
    ] as const)(
      '%s preserves an explicitly selected origin',
      async (method, fromX, toX) => {
        mockWdaClient.getWindowSize.mockResolvedValue({
          width: 402,
          height: 874,
        });
        const failure = new Error('stop after first observed gesture');
        mockWdaClient.swipe.mockRejectedValue(failure);
        await expect(device[method]({ left: fromX, top: 200 })).rejects.toThrow(
          failure,
        );
        expect(mockWdaClient.swipe).toHaveBeenCalledExactlyOnceWith(
          fromX,
          200,
          toX,
          200,
          300,
        );
      },
    );
  });

  describe('boundary scroll failures', () => {
    it('rejects an invalid origin instead of reporting boundary success', async () => {
      await device.connect();
      await expect(
        device.scrollUntilTop({ left: -1, top: 400 }),
      ).rejects.toThrow('origin');
      expect(mockWdaClient.swipe).not.toHaveBeenCalled();
    });

    it('propagates a failed gesture instead of treating unchanged content as success', async () => {
      await device.connect();
      const error = new Error('WDA connection lost');
      mockWdaClient.swipe.mockRejectedValue(error);
      await expect(device.scrollUntilBottom()).rejects.toThrow(error);
      expect(mockWdaClient.swipe).toHaveBeenCalledTimes(1);
    });
  });

  describe('default scroll coverage', () => {
    it.each([
      ['scrollDown', 375, 812, [188, 690, 188, 122, 1420]],
      ['scrollUp', 375, 812, [188, 122, 188, 690, 1420]],
      ['scrollRight', 375, 812, [319, 406, 56, 406, 1000]],
      ['scrollLeft', 375, 812, [56, 406, 319, 406, 1000]],
      ['scrollDown', 812, 375, [406, 319, 406, 56, 1000]],
      ['scrollUp', 812, 375, [406, 56, 406, 319, 1000]],
      ['scrollRight', 812, 375, [690, 188, 122, 188, 1420]],
      ['scrollLeft', 812, 375, [122, 188, 690, 188, 1420]],
    ] as const)(
      '%s uses bounded endpoints and at least one second of distance-based timing on %ix%i',
      async (method, width, height, expected) => {
        mockWdaClient.getWindowSize.mockResolvedValue({ width, height });
        await device[method]();
        expect(mockWdaClient.swipe).toHaveBeenCalledWith(...expected);
      },
    );

    it('preserves explicit distances and located starting points', async () => {
      await device.scrollDown(100);
      expect(mockWdaClient.swipe).toHaveBeenLastCalledWith(
        188,
        406,
        188,
        306,
        500,
      );
      await device.scrollDown(undefined, { left: 80, top: 300 });
      expect(mockWdaClient.swipe).toHaveBeenLastCalledWith(
        80,
        300,
        80,
        29,
        500,
      );
    });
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

  it('skips post-input settling while preserving keyboard preparation', async () => {
    const delay = rs.spyOn(CoreUtils, 'sleep').mockResolvedValue(undefined);
    try {
      const action = device
        .actionSpace()
        .find((item) => item.name === 'Input')!;
      await action.call(
        { value: 'account', mode: 'typeOnly', autoDismissKeyboard: false },
        { task: {}, skipDefaultWait: true } as ExecutorContext,
      );
      expect(mockWdaClient.typeText).toHaveBeenCalledWith('account');
      expect(mockWdaClient.waitForInputFocus).toHaveBeenCalledOnce();
      expect(delay).not.toHaveBeenCalledWith(300);
      await action.call(
        { value: 'password', mode: 'typeOnly', autoDismissKeyboard: false },
        mockExecutorContext,
      );
      expect(delay).toHaveBeenCalledWith(300);
    } finally {
      delay.mockRestore();
    }
  });

  describe('input readiness and replacement', () => {
    it('waits before clearing a prefilled field and sends replacement text once', async () => {
      let focused = false;
      let text = 'old text';
      const events: string[] = [];
      mockWdaClient.waitForInputFocus.mockImplementation(async () => {
        focused = true;
        events.push('ready');
      });
      mockWdaClient.clearActiveElement.mockImplementation(async () => {
        events.push('clear');
        if (!focused) return false;
        text = '';
        return true;
      });
      mockWdaClient.typeText.mockImplementation(async (value: string) => {
        events.push('type');
        text += value;
      });
      await device.inputPrimitives.keyboard.typeText('new text', {
        target: { center: [10, 20] },
        replace: true,
        autoDismissKeyboard: false,
      });
      expect(text).toBe('new text');
      expect(events).toEqual(['ready', 'clear', 'ready', 'type']);
      expect(mockWdaClient.typeText).toHaveBeenCalledTimes(1);
    });

    it('continues when the clear lookup finds no active element', async () => {
      mockWdaClient.clearActiveElement.mockResolvedValue(false);
      await device.inputPrimitives.keyboard.typeText('new text', {
        target: { center: [10, 20] },
        autoDismissKeyboard: false,
      });
      expect(mockWdaClient.typeText).toHaveBeenCalledExactlyOnceWith(
        'new text',
      );
    });

    it('clears a located inaccessible field without typing a replacement', async () => {
      mockWdaClient.waitForInputFocus.mockRejectedValue(
        new InputFocusUnavailableError('no focus'),
      );
      await device.clearInput({ center: [10, 20] } as any);
      expect(mockWdaClient.selectAllFromMenu).toHaveBeenCalledExactlyOnceWith(
        undefined,
      );
      expect(mockWdaClient.typeRawKeys).toHaveBeenCalledExactlyOnceWith(['\b']);
      expect(mockWdaClient.typeText).not.toHaveBeenCalled();
    });

    it.each(['clear', 'replace'] as const)(
      '%s sends one batch of Backspaces when WDA cannot select all',
      async (mode) => {
        mockWdaClient.clearActiveElement.mockResolvedValue(false);
        mockWdaClient.selectAllFromMenu.mockResolvedValue(false);
        await device
          .actionSpace()
          .find((a) => a.name === 'Input')!
          .call(
            {
              locate: { center: [10, 20] },
              mode,
              value: 'new',
              autoDismissKeyboard: false,
            } as any,
            mockExecutorContext,
          );
        expect(mockWdaClient.typeRawKeys).toHaveBeenCalledExactlyOnceWith([
          '\b'.repeat(50),
        ]);
        expect(mockWdaClient.tap).toHaveBeenCalledTimes(1);
        expect(mockWdaClient.longPress).not.toHaveBeenCalled();
        expect(mockWdaClient.typeText).toHaveBeenCalledTimes(
          mode === 'replace' ? 1 : 0,
        );
      },
    );

    it('propagates a failed deletion before typing replacement text', async () => {
      mockWdaClient.clearActiveElement.mockResolvedValue(false);
      mockWdaClient.selectAllFromMenu.mockResolvedValue(false);
      mockWdaClient.typeRawKeys.mockRejectedValue(new Error('WDA keys failed'));
      await expect(
        device.inputPrimitives.keyboard.typeText('new', {
          target: { center: [10, 20] },
        }),
      ).rejects.toThrow('WDA keys failed');
      expect(mockWdaClient.typeText).not.toHaveBeenCalled();
    });

    it('does not delete or append when the selection fails', async () => {
      mockWdaClient.clearActiveElement.mockResolvedValue(false);
      mockWdaClient.selectAllFromMenu.mockRejectedValue(new Error('no menu'));
      await expect(
        device.inputPrimitives.keyboard.typeText('new', {
          target: { center: [10, 20] },
        }),
      ).rejects.toThrow('no menu');
      expect(mockWdaClient.typeRawKeys).not.toHaveBeenCalled();
      expect(mockWdaClient.typeText).not.toHaveBeenCalled();
    });

    it('propagates a failed native clear without typing', async () => {
      mockWdaClient.clearActiveElement.mockRejectedValue(
        new Error('stale clear'),
      );
      await expect(
        device.inputPrimitives.keyboard.typeText('new text', {
          target: { center: [10, 20] },
        }),
      ).rejects.toThrow('stale clear');
      expect(mockWdaClient.typeText).not.toHaveBeenCalled();
    });

    it.each([true, false])(
      'types once when native focus is unavailable for a located input (replace=%s)',
      async (replace) => {
        mockWdaClient.waitForInputFocus.mockRejectedValue(
          new InputFocusUnavailableError('no focus'),
        );
        await device.inputPrimitives.keyboard.typeText('new text', {
          target: { center: [10, 20] },
          replace,
          autoDismissKeyboard: false,
        });
        expect(mockWdaClient.waitForInputFocus).toHaveBeenCalledOnce();
        expect(mockWdaClient.clearActiveElement).not.toHaveBeenCalled();
        expect(mockWdaClient.tap).toHaveBeenCalledTimes(1);
        expect(mockWdaClient.typeText).toHaveBeenCalledExactlyOnceWith(
          'new text',
        );
        expect(mockWdaClient.selectAllFromMenu).toHaveBeenCalledTimes(
          replace ? 1 : 0,
        );
        expect(mockWdaClient.typeRawKeys).not.toHaveBeenCalled();
      },
    );

    it.each([
      'changed App',
      'invalid App response',
      'invalid App after tap',
      'App request failed',
      'keyboard request failed',
      'tap failed',
    ])('does not send text with %s', async (condition) => {
      mockWdaClient.waitForInputFocus.mockRejectedValue(
        new InputFocusUnavailableError('no focus'),
      );
      mockWdaClient.isKeyboardVisible.mockResolvedValue(true);
      if (condition === 'changed App' || condition === 'invalid App after tap')
        mockWdaClient.executeRequest
          .mockResolvedValueOnce({ value: { bundleId: 'test.app' } })
          .mockResolvedValueOnce({
            value: condition === 'changed App' ? { bundleId: 'other.app' } : {},
          });
      if (condition === 'invalid App response')
        mockWdaClient.executeRequest.mockResolvedValue({ value: {} });
      if (condition === 'App request failed')
        mockWdaClient.executeRequest.mockRejectedValue(
          new Error('transport failed'),
        );
      if (condition === 'keyboard request failed')
        mockWdaClient.isKeyboardVisible.mockRejectedValue(
          new Error('transport failed'),
        );
      if (condition === 'tap failed')
        mockWdaClient.tap.mockRejectedValue(new Error('tap failed'));
      await expect(
        device.inputPrimitives.keyboard.typeText('new text', {
          target: { center: [10, 20] },
          replace: false,
          autoDismissKeyboard: false,
        }),
      ).rejects.toThrow();
      expect(mockWdaClient.typeText).not.toHaveBeenCalled();
      expect(mockWdaClient.typeRawKeys).not.toHaveBeenCalled();
    });

    it('polls keyboard visibility during animation without re-tapping or warning', async () => {
      const sleepSpy = rs.spyOn(CoreUtils, 'sleep').mockResolvedValue();
      const warnSpy = rs.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        mockWdaClient.waitForInputFocus.mockRejectedValue(
          new InputFocusUnavailableError('no focus'),
        );
        mockWdaClient.isKeyboardVisible
          .mockResolvedValueOnce(false)
          .mockResolvedValueOnce(false)
          .mockResolvedValueOnce(true);

        await device.inputPrimitives.keyboard.typeText('new text', {
          target: { center: [10, 20] },
          replace: false,
          autoDismissKeyboard: false,
        });

        expect(mockWdaClient.isKeyboardVisible).toHaveBeenCalledTimes(3);
        expect(mockWdaClient.tap).toHaveBeenCalledTimes(1);
        expect(warnSpy).not.toHaveBeenCalled();
        expect(mockWdaClient.typeText).toHaveBeenCalledExactlyOnceWith(
          'new text',
        );
      } finally {
        warnSpy.mockRestore();
        sleepSpy.mockRestore();
      }
    });

    it('re-taps the located input once when keyboard is initially hidden and succeeds once keyboard appears', async () => {
      let now = 0;
      const nowSpy = rs.spyOn(Date, 'now').mockImplementation(() => now);
      const sleepSpy = rs
        .spyOn(CoreUtils, 'sleep')
        .mockImplementation(async (ms) => {
          now += ms;
        });
      const warnSpy = rs.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        mockWdaClient.waitForInputFocus.mockRejectedValue(
          new InputFocusUnavailableError('no focus'),
        );
        let tapCount = 0;
        mockWdaClient.tap.mockImplementation(async () => {
          tapCount += 1;
        });
        mockWdaClient.isKeyboardVisible.mockImplementation(async () => {
          return tapCount >= 2;
        });

        await device.inputPrimitives.keyboard.typeText('new text', {
          target: { center: [10, 20] },
          replace: false,
          autoDismissKeyboard: false,
        });

        expect(mockWdaClient.tap).toHaveBeenCalledTimes(2);
        expect(mockWdaClient.tap).toHaveBeenNthCalledWith(1, 10, 20);
        expect(mockWdaClient.tap).toHaveBeenNthCalledWith(2, 10, 20);
        expect(warnSpy).not.toHaveBeenCalled();
        expect(mockWdaClient.typeText).toHaveBeenCalledExactlyOnceWith(
          'new text',
        );
      } finally {
        warnSpy.mockRestore();
        sleepSpy.mockRestore();
        nowSpy.mockRestore();
      }
    });

    it.each([true, false])(
      're-taps, warns, and proceeds when keyboard stays absent from WDA tree (replace=%s)',
      async (replace) => {
        let now = 0;
        const nowSpy = rs.spyOn(Date, 'now').mockImplementation(() => now);
        const sleepSpy = rs
          .spyOn(CoreUtils, 'sleep')
          .mockImplementation(async (ms) => {
            now += ms;
          });
        const warnSpy = rs.spyOn(console, 'warn').mockImplementation(() => {});
        try {
          mockWdaClient.waitForInputFocus.mockRejectedValue(
            new InputFocusUnavailableError('no focus'),
          );
          mockWdaClient.isKeyboardVisible.mockResolvedValue(false);

          await device.inputPrimitives.keyboard.typeText('new text', {
            target: { center: [10, 20] },
            replace,
            autoDismissKeyboard: false,
          });

          expect(mockWdaClient.tap).toHaveBeenCalledTimes(2);
          expect(
            mockWdaClient.isKeyboardVisible.mock.calls.length,
          ).toBeGreaterThan(2);
          expect(warnSpy).toHaveBeenCalledWith(
            '[Midscene]',
            expect.stringContaining(
              'iOS keyboard was not detected in the WDA accessibility tree',
            ),
          );
          expect(mockWdaClient.typeText).toHaveBeenCalledExactlyOnceWith(
            'new text',
          );
        } finally {
          warnSpy.mockRestore();
          sleepSpy.mockRestore();
          nowSpy.mockRestore();
        }
      },
    );

    it('aborts without re-tapping if foreground app changed before keyboard fallback retry', async () => {
      let now = 0;
      const nowSpy = rs.spyOn(Date, 'now').mockImplementation(() => now);
      const sleepSpy = rs
        .spyOn(CoreUtils, 'sleep')
        .mockImplementation(async (ms) => {
          now += ms;
        });
      try {
        mockWdaClient.waitForInputFocus.mockRejectedValue(
          new InputFocusUnavailableError('no focus'),
        );
        mockWdaClient.isKeyboardVisible.mockResolvedValue(false);
        mockWdaClient.executeRequest
          .mockResolvedValueOnce({ value: { bundleId: 'test.app' } })
          .mockResolvedValueOnce({ value: { bundleId: 'other.app' } });

        await expect(
          device.inputPrimitives.keyboard.typeText('new text', {
            target: { center: [10, 20] },
            replace: false,
            autoDismissKeyboard: false,
          }),
        ).rejects.toThrow('Foreground App changed during input');
        expect(mockWdaClient.tap).toHaveBeenCalledTimes(1);
        expect(mockWdaClient.typeText).not.toHaveBeenCalled();
      } finally {
        sleepSpy.mockRestore();
        nowSpy.mockRestore();
      }
    });

    it('aborts without sending text if foreground app changes after re-tap', async () => {
      let now = 0;
      const nowSpy = rs.spyOn(Date, 'now').mockImplementation(() => now);
      const sleepSpy = rs
        .spyOn(CoreUtils, 'sleep')
        .mockImplementation(async (ms) => {
          now += ms;
        });
      try {
        mockWdaClient.waitForInputFocus.mockRejectedValue(
          new InputFocusUnavailableError('no focus'),
        );
        mockWdaClient.isKeyboardVisible.mockResolvedValue(false);
        mockWdaClient.executeRequest
          .mockResolvedValueOnce({ value: { bundleId: 'test.app' } })
          .mockResolvedValueOnce({ value: { bundleId: 'test.app' } })
          .mockResolvedValueOnce({ value: { bundleId: 'other.app' } });

        await expect(
          device.inputPrimitives.keyboard.typeText('new text', {
            target: { center: [10, 20] },
            replace: false,
            autoDismissKeyboard: false,
          }),
        ).rejects.toThrow('Foreground App changed during input');
        expect(mockWdaClient.tap).toHaveBeenCalledTimes(2);
        expect(mockWdaClient.typeText).not.toHaveBeenCalled();
      } finally {
        sleepSpy.mockRestore();
        nowSpy.mockRestore();
      }
    });

    it('skips keyboard visibility check, re-tap, and warning when skipKeyboardVisibilityCheck is enabled on device', async () => {
      const warnSpy = rs.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const skipDevice = new IOSDevice({
          skipKeyboardVisibilityCheck: true,
        });
        mockWdaClient.waitForInputFocus.mockRejectedValue(
          new InputFocusUnavailableError('no focus'),
        );
        mockWdaClient.isKeyboardVisible.mockResolvedValue(false);

        await skipDevice.inputPrimitives.keyboard.typeText('new text', {
          target: { center: [10, 20] },
          replace: false,
          autoDismissKeyboard: false,
        });

        expect(mockWdaClient.isKeyboardVisible).not.toHaveBeenCalled();
        expect(mockWdaClient.tap).toHaveBeenCalledTimes(1);
        expect(warnSpy).not.toHaveBeenCalled();
        expect(mockWdaClient.typeText).toHaveBeenCalledExactlyOnceWith(
          'new text',
        );
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('propagates a re-tap failure without sending text', async () => {
      let now = 0;
      const nowSpy = rs.spyOn(Date, 'now').mockImplementation(() => now);
      const sleepSpy = rs
        .spyOn(CoreUtils, 'sleep')
        .mockImplementation(async (ms) => {
          now += ms;
        });
      try {
        mockWdaClient.waitForInputFocus.mockRejectedValue(
          new InputFocusUnavailableError('no focus'),
        );
        mockWdaClient.isKeyboardVisible.mockResolvedValue(false);
        mockWdaClient.tap
          .mockResolvedValueOnce(undefined)
          .mockRejectedValueOnce(new Error('re-tap failed'));

        await expect(
          device.inputPrimitives.keyboard.typeText('new text', {
            target: { center: [10, 20] },
            replace: false,
            autoDismissKeyboard: false,
          }),
        ).rejects.toThrow('re-tap failed');
        expect(mockWdaClient.tap).toHaveBeenCalledTimes(2);
        expect(mockWdaClient.typeText).not.toHaveBeenCalled();
      } finally {
        sleepSpy.mockRestore();
        nowSpy.mockRestore();
      }
    });

    it('re-taps, warns, and proceeds for clearInput when keyboard stays absent from WDA tree', async () => {
      let now = 0;
      const nowSpy = rs.spyOn(Date, 'now').mockImplementation(() => now);
      const sleepSpy = rs
        .spyOn(CoreUtils, 'sleep')
        .mockImplementation(async (ms) => {
          now += ms;
        });
      const warnSpy = rs.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        mockWdaClient.waitForInputFocus.mockRejectedValue(
          new InputFocusUnavailableError('no focus'),
        );
        mockWdaClient.isKeyboardVisible.mockResolvedValue(false);
        mockWdaClient.selectAllFromMenu.mockResolvedValue(false);

        await device.inputPrimitives.keyboard.clearInput({ center: [10, 20] });

        expect(mockWdaClient.tap).toHaveBeenCalledTimes(2);
        expect(warnSpy).toHaveBeenCalledWith(
          '[Midscene]',
          expect.stringContaining(
            'iOS keyboard was not detected in the WDA accessibility tree',
          ),
        );
        expect(mockWdaClient.typeRawKeys).toHaveBeenCalledExactlyOnceWith([
          '\b'.repeat(50),
        ]);
      } finally {
        warnSpy.mockRestore();
        sleepSpy.mockRestore();
        nowSpy.mockRestore();
      }
    });

    it('skips keyboard visibility check and re-tap for clearInput when skipKeyboardVisibilityCheck is enabled', async () => {
      const warnSpy = rs.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const skipDevice = new IOSDevice({
          skipKeyboardVisibilityCheck: true,
        });
        mockWdaClient.waitForInputFocus.mockRejectedValue(
          new InputFocusUnavailableError('no focus'),
        );
        mockWdaClient.isKeyboardVisible.mockResolvedValue(false);
        mockWdaClient.selectAllFromMenu.mockResolvedValue(false);

        await skipDevice.inputPrimitives.keyboard.clearInput({
          center: [10, 20],
        });

        expect(mockWdaClient.isKeyboardVisible).not.toHaveBeenCalled();
        expect(mockWdaClient.tap).toHaveBeenCalledTimes(1);
        expect(warnSpy).not.toHaveBeenCalled();
        expect(mockWdaClient.typeRawKeys).toHaveBeenCalledExactlyOnceWith([
          '\b'.repeat(50),
        ]);
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('still enforces foreground app check when skipKeyboardVisibilityCheck is enabled', async () => {
      mockWdaClient.waitForInputFocus.mockRejectedValue(
        new InputFocusUnavailableError('no focus'),
      );
      mockWdaClient.executeRequest
        .mockResolvedValueOnce({ value: { bundleId: 'test.app' } })
        .mockResolvedValueOnce({ value: { bundleId: 'other.app' } });

      await expect(
        device.inputPrimitives.keyboard.typeText('new text', {
          target: { center: [10, 20] },
          replace: false,
          autoDismissKeyboard: false,
          skipKeyboardVisibilityCheck: true,
        }),
      ).rejects.toThrow('Foreground App changed during input');
      expect(mockWdaClient.isKeyboardVisible).not.toHaveBeenCalled();
      expect(mockWdaClient.typeText).not.toHaveBeenCalled();
    });

    it.each([
      { replace: false },
      { target: { center: [10, 20] }, replace: true },
    ])(
      'preserves native focus requirements after a protocol error (%j)',
      async (options) => {
        const error = new Error('focus timed out');
        mockWdaClient.waitForInputFocus.mockRejectedValue(error);
        await expect(
          device.inputPrimitives.keyboard.typeText('new text', options),
        ).rejects.toBe(error);
        expect(mockWdaClient.isKeyboardVisible).not.toHaveBeenCalled();
        expect(mockWdaClient.typeText).not.toHaveBeenCalled();
        expect(mockWdaClient.clearActiveElement).not.toHaveBeenCalled();
      },
    );

    it('stops default replacement on changed app when native focus is missing', async () => {
      mockWdaClient.waitForInputFocus.mockRejectedValue(
        new InputFocusUnavailableError('no focus'),
      );
      mockWdaClient.executeRequest.mockResolvedValueOnce({
        value: { bundleId: 'old.app' },
      });
      await expect(
        device.inputPrimitives.keyboard.typeText('new', {
          target: { center: [10, 20] },
        }),
      ).rejects.toThrow();
      expect(mockWdaClient.typeText).not.toHaveBeenCalled();
    });

    it('retains native typeOnly when a hardware keyboard is in use and app info is unavailable', async () => {
      mockWdaClient.isKeyboardVisible.mockResolvedValue(false);
      mockWdaClient.executeRequest.mockRejectedValue(new Error('unsupported'));
      await device.inputPrimitives.keyboard.typeText('test', {
        target: { center: [10, 20] },
        replace: false,
        autoDismissKeyboard: false,
      });
      expect(mockWdaClient.typeText).toHaveBeenCalledExactlyOnceWith('test');
      expect(mockWdaClient.isKeyboardVisible).not.toHaveBeenCalled();
    });

    it('propagates native focus protocol failures even when the keyboard is visible', async () => {
      const error = new Error('invalid session id');
      mockWdaClient.waitForInputFocus.mockRejectedValue(error);
      await expect(
        device.inputPrimitives.keyboard.typeText('test', {
          target: { center: [10, 20] },
          replace: false,
        }),
      ).rejects.toBe(error);
      expect(mockWdaClient.typeText).not.toHaveBeenCalled();
    });

    it('never retries an ambiguous key delivery failure', async () => {
      mockWdaClient.typeText.mockRejectedValue(
        new Error('response lost after send'),
      );
      await expect(
        device.inputPrimitives.keyboard.typeText('new text', {
          target: { center: [10, 20] },
          replace: false,
          autoDismissKeyboard: false,
        }),
      ).rejects.toThrow('response lost after send');
      expect(mockWdaClient.typeText).toHaveBeenCalledTimes(1);
    });

    it('only focuses when focusOnly is requested', async () => {
      await device.inputPrimitives.keyboard.typeText('new text', {
        target: { center: [10, 20] },
        replace: false,
        focusOnly: true,
      });
      expect(mockWdaClient.tap).toHaveBeenCalledTimes(1);
      expect(mockWdaClient.executeRequest).not.toHaveBeenCalled();
      expect(mockWdaClient.isKeyboardVisible).not.toHaveBeenCalled();
      expect(mockWdaClient.typeText).not.toHaveBeenCalled();
    });

    it('preserves explicit typeOnly append semantics', async () => {
      let text = 'old ';
      mockWdaClient.typeText.mockImplementation(async (value: string) => {
        text += value;
      });
      await device.inputPrimitives.keyboard.typeText('new', {
        target: { center: [10, 20] },
        replace: false,
        autoDismissKeyboard: false,
      });
      expect(text).toBe('old new');
      expect(mockWdaClient.clearActiveElement).not.toHaveBeenCalled();
    });
  });

  describe('Constructor', () => {
    it('should create device with options', () => {
      expect(device).toBeDefined();
      expect(device.interfaceType).toBe('ios');
    });

    it('should create device with default options', () => {
      const defaultDevice = new IOSDevice();
      expect(defaultDevice).toBeDefined();
      expect(defaultDevice.interfaceType).toBe('ios');
    });

    it('should create device with custom options', () => {
      const customDevice = new IOSDevice({
        wdaPort: 9100,
        wdaHost: 'custom-host',
        autoDismissKeyboard: false,
      });

      expect(customDevice).toBeDefined();
      expect(customDevice.interfaceType).toBe('ios');
    });

    it('should use default WDA settings when not specified', () => {
      const device = new IOSDevice();
      expect(MockedWdaClient).toHaveBeenCalledWith({
        port: DEFAULT_WDA_PORT,
        host: 'localhost',
      });
    });

    it('should use custom WDA settings when specified', () => {
      const device = new IOSDevice({
        wdaPort: 9100,
        wdaHost: 'custom-host',
      });
      expect(MockedWdaClient).toHaveBeenCalledWith({
        port: 9100,
        host: 'custom-host',
      });
    });

    it('should pass existing WDA session ID when specified', () => {
      const device = new IOSDevice({
        wdaPort: 9100,
        wdaHost: 'custom-host',
        sessionId: 'external-session-id',
      });
      expect(device).toBeDefined();
      expect(MockedWdaClient).toHaveBeenCalledWith({
        port: 9100,
        host: 'custom-host',
        sessionId: 'external-session-id',
      });
    });

    it('passes the full WDA base URL to requests and readiness checks', () => {
      new IOSDevice({
        wdaBaseUrl: 'https://gateway.example/code/wda',
      });
      expect(MockedWdaClient).toHaveBeenCalledWith({
        port: DEFAULT_WDA_PORT,
        host: 'localhost',
        baseUrl: 'https://gateway.example/code/wda',
      });
      expect(MockedWdaManager.getInstance).toHaveBeenCalledWith(
        DEFAULT_WDA_PORT,
        'localhost',
        'https://gateway.example/code/wda',
      );
    });

    it.each([
      { wdaHost: 'localhost' },
      { wdaPort: 8100 },
      { wdaHost: 'localhost', wdaPort: 8100 },
    ])('rejects a base URL combined with host or port: %j', (connection) => {
      expect(
        () =>
          new IOSDevice({
            wdaBaseUrl: 'https://gateway.example/code/wda',
            ...connection,
          }),
      ).toThrow(/wdaBaseUrl cannot be used with wdaHost or wdaPort/);
    });
  });

  describe('Device Info', () => {
    it('should have correct interface type', () => {
      expect(device.interfaceType).toBe('ios');
    });

    it('should provide device description', async () => {
      await device.connect(); // Connect first to get device info
      const description = device.describe();
      expect(description).toContain('UDID: test-device-udid');
      expect(description).toContain('Name: Test Device');
      expect(description).toContain('Model: iPhone 15');
    });
  });

  describe('Action Space', () => {
    it('should provide action space with iOS-specific actions', () => {
      const actions = device.actionSpace();
      expect(Array.isArray(actions)).toBe(true);
      expect(actions.length).toBeGreaterThan(0);

      const actionNames = actions.map((action) => action.name);
      expect(actionNames).toContain('Tap');
      expect(actionNames).toContain('Input');
      expect(actionNames).toContain('Scroll');
      expect(actionNames).toContain('IOSHomeButton');
      expect(actionNames).toContain('LongPress');
      expect(actionNames).toContain('IOSAppSwitcher');
    });

    it('should include custom actions when provided', () => {
      const customAction: DeviceAction = {
        name: 'CustomAction',
        description: 'A custom action for testing',
        call: rs.fn(async () => undefined),
      };

      const deviceWithCustomActions = new IOSDevice({
        customActions: [customAction],
      });

      const actions = deviceWithCustomActions.actionSpace();
      const actionNames = actions.map((action) => action.name);
      expect(actionNames).toContain('CustomAction');
    });
  });

  describe('Pointer capability', () => {
    it('should route pointer gestures through WDA primitives', async () => {
      await device.inputPrimitives.pointer.tap({ x: 10.4, y: 20.6 });
      await device.inputPrimitives.touch.swipe(
        { x: 1, y: 2 },
        { x: 3, y: 4 },
        { duration: 123, repeat: 2 },
      );

      expect(mockWdaClient.tap).toHaveBeenCalledWith(10, 21);
      expect(mockWdaClient.swipe).toHaveBeenNthCalledWith(1, 1, 2, 3, 4, 123);
      expect(mockWdaClient.swipe).toHaveBeenNthCalledWith(2, 1, 2, 3, 4, 123);
    });

    it('should share tap implementation between actionSpace and pointer', async () => {
      const tapAction = device
        .actionSpace()
        .find((action) => action.name === 'Tap');

      await tapAction?.call(
        {
          locate: { center: [11.2, 22.8] },
        } as any,
        mockExecutorContext,
      );
      await device.inputPrimitives.pointer.tap({ x: 33.2, y: 44.8 });

      expect(mockWdaClient.tap).toHaveBeenNthCalledWith(1, 11, 23);
      expect(mockWdaClient.tap).toHaveBeenNthCalledWith(2, 33, 45);
    });

    it('should share input implementation between actionSpace and pointer', async () => {
      const inputAction = device
        .actionSpace()
        .find((action) => action.name === 'Input');

      await inputAction?.call(
        {
          value: 'from action',
          locate: { center: [10, 20] },
          mode: 'replace',
          autoDismissKeyboard: false,
        } as any,
        mockExecutorContext,
      );
      await device.inputPrimitives.keyboard.typeText('from pointer', {
        target: {
          center: [30, 40],
        },
        replace: true,
        autoDismissKeyboard: false,
      } as any);

      expect(mockWdaClient.tap).toHaveBeenNthCalledWith(1, 10, 20);
      expect(mockWdaClient.tap).toHaveBeenNthCalledWith(2, 30, 40);
      expect(mockWdaClient.clearActiveElement).toHaveBeenCalledTimes(2);
      expect(mockWdaClient.typeText).toHaveBeenNthCalledWith(1, 'from action');
      expect(mockWdaClient.typeText).toHaveBeenNthCalledWith(2, 'from pointer');
    });

    it('forces one WDA call per Unicode character for sequential input', async () => {
      device.options = {
        ...device.options,
        inputStrategy: 'sequential',
      };
      await device.inputPrimitives.keyboard.typeText('A😀B', {
        replace: false,
        autoDismissKeyboard: false,
      });

      expect(mockWdaClient.typeRawKeys.mock.calls).toEqual([
        [['A']],
        [['😀']],
        [['B']],
      ]);
      expect(mockWdaClient.typeText).not.toHaveBeenCalled();
    });

    it('rejects bulk input when the device has a positive keyboard delay', async () => {
      const delayedDevice = new IOSDevice({
        keyboardTypeDelay: 10,
        autoDismissKeyboard: false,
      });

      await expect(
        delayedDevice.inputPrimitives.keyboard.typeText('hello', {
          inputStrategy: 'bulk',
          target: { center: [10, 20] },
        }),
      ).rejects.toThrow(
        'inputStrategy "bulk" requires keyboardTypeDelay to be omitted or set to 0; use inputStrategy "sequential" for delayed input',
      );
      expect(mockWdaClient.clearActiveElement).not.toHaveBeenCalled();
    });

    it('should restore an auto-dismissed input target before a following key press', async () => {
      await device.inputPrimitives.keyboard.typeText('draft task', {
        target: { center: [30, 40] },
        replace: false,
      } as any);
      mockWdaClient.tap.mockClear();

      await device.inputPrimitives.keyboard.keyboardPress('Enter');

      expect(mockWdaClient.tap).toHaveBeenCalledOnce();
      expect(mockWdaClient.tap).toHaveBeenCalledWith(30, 40);
      expect(mockWdaClient.pressKey).toHaveBeenCalledWith('Enter');
    });

    it('should discard a pending focus restore after another pointer tap', async () => {
      await device.inputPrimitives.keyboard.typeText('draft task', {
        target: { center: [30, 40] },
        replace: false,
      } as any);
      mockWdaClient.tap.mockClear();

      await device.inputPrimitives.pointer.tap({ x: 100, y: 200 });
      await device.inputPrimitives.keyboard.keyboardPress('Enter');

      expect(mockWdaClient.tap).toHaveBeenCalledOnce();
      expect(mockWdaClient.tap).toHaveBeenCalledWith(100, 200);
      expect(mockWdaClient.pressKey).toHaveBeenCalledWith('Enter');
    });

    it('should not restore an auto-dismissed target for a non-submit key', async () => {
      await device.inputPrimitives.keyboard.typeText('draft task', {
        target: { center: [30, 40] },
        replace: false,
      } as any);
      mockWdaClient.tap.mockClear();

      await device.inputPrimitives.keyboard.keyboardPress('Backspace');

      expect(mockWdaClient.tap).not.toHaveBeenCalled();
      expect(mockWdaClient.pressKey).toHaveBeenCalledWith('Backspace');
    });

    it('should discard an expired keyboard follow-up target', async () => {
      const nowSpy = rs.spyOn(Date, 'now').mockReturnValue(1_000);
      try {
        await device.inputPrimitives.keyboard.typeText('draft task', {
          target: { center: [30, 40] },
          replace: false,
        } as any);
        mockWdaClient.tap.mockClear();
        nowSpy.mockReturnValue(31_001);

        await device.inputPrimitives.keyboard.keyboardPress('Enter');

        expect(mockWdaClient.tap).not.toHaveBeenCalled();
        expect(mockWdaClient.pressKey).toHaveBeenCalledWith('Enter');
      } finally {
        nowSpy.mockRestore();
      }
    });

    it('should restore focus for a following Tab navigation key', async () => {
      await device.inputPrimitives.keyboard.typeText('draft task', {
        target: { center: [30, 40] },
        replace: false,
      } as any);
      mockWdaClient.tap.mockClear();

      await device.inputPrimitives.keyboard.keyboardPress('Tab');

      expect(mockWdaClient.tap).toHaveBeenCalledWith(30, 40);
      expect(mockWdaClient.pressKey).toHaveBeenCalledWith('Tab');
    });

    it('should discard a pending target before a custom action', async () => {
      const customCall = rs.fn().mockResolvedValue(undefined);
      (device as any).customActions = [
        { name: 'CustomMutation', call: customCall },
      ];
      await device.inputPrimitives.keyboard.typeText('draft task', {
        target: { center: [30, 40] },
        replace: false,
      } as any);
      mockWdaClient.tap.mockClear();

      await device
        .actionSpace()
        .find(({ name }) => name === 'CustomMutation')
        ?.call(undefined, mockExecutorContext);
      await device.inputPrimitives.keyboard.keyboardPress('Enter');

      expect(customCall).toHaveBeenCalledOnce();
      expect(mockWdaClient.tap).not.toHaveBeenCalled();
      expect(mockWdaClient.pressKey).toHaveBeenCalledWith('Enter');
    });

    it('should not restore focus when auto-dismiss is disabled', async () => {
      await device.inputPrimitives.keyboard.typeText('draft task', {
        target: { center: [30, 40] },
        replace: false,
        autoDismissKeyboard: false,
      } as any);
      mockWdaClient.tap.mockClear();

      await device.inputPrimitives.keyboard.keyboardPress('Enter');

      expect(mockWdaClient.tap).not.toHaveBeenCalled();
      expect(mockWdaClient.pressKey).toHaveBeenCalledWith('Enter');
    });

    it('should focus an explicit keyboard press target', async () => {
      await device.inputPrimitives.keyboard.keyboardPress('Enter', {
        target: { center: [50, 60] },
      } as any);

      expect(mockWdaClient.tap).toHaveBeenCalledWith(50, 60);
      expect(mockWdaClient.pressKey).toHaveBeenCalledWith('Enter');
    });
  });

  describe('Device Operations', () => {
    it('should connect to device successfully', async () => {
      await expect(device.connect()).resolves.not.toThrow();
      expect(mockWdaClient.createSession).toHaveBeenCalled();
    });

    it('should reuse an existing WDA session without creating a new one', async () => {
      const externalSessionDevice = new IOSDevice({
        wdaPort: DEFAULT_WDA_PORT,
        wdaHost: 'localhost',
        sessionId: 'external-session-id',
      });

      await expect(externalSessionDevice.connect()).resolves.not.toThrow();

      expect(mockWdaClient.createSession).not.toHaveBeenCalled();
      expect(mockWdaClient.setupExistingSession).toHaveBeenCalled();

      await externalSessionDevice.destroy();
    });

    it('should handle connection failure', async () => {
      mockWdaClient.createSession = rs
        .fn()
        .mockRejectedValue(new Error('Connection failed'));

      await expect(device.connect()).rejects.toThrow('Connection failed');
    });

    it('uses display coordinates when a split window covers only part of the screenshot', async () => {
      const selected = new IOSDevice({
        wdaDisplayId: 3,
        defaultActiveApplication: 'dev.midscene.duoprobe',
        sessionId: 'test-session',
      });
      mockWdaClient.getDisplaySize.mockResolvedValue({
        width: 951,
        height: 669,
        scale: 3,
      });
      await selected.connect();
      expect(mockWdaClient.selectDisplay).toHaveBeenCalledWith(3);
      expect(mockWdaClient.setDefaultActiveApplication).toHaveBeenCalledWith(
        'dev.midscene.duoprobe',
      );
      await expect(selected.size()).resolves.toEqual({
        width: 951,
        height: 669,
      });
      expect(mockWdaClient.getWindowSize).not.toHaveBeenCalled();
      await selected.destroy();
    });

    it('rejects an unsupported display selection', async () => {
      const selected = new IOSDevice({ wdaDisplayId: 3 });
      mockWdaClient.selectDisplay.mockRejectedValue(
        new Error('unsupported display'),
      );
      await expect(selected.connect()).rejects.toThrow('unsupported display');
      expect(mockWdaClient.deleteSession).toHaveBeenCalledOnce();
      await selected.destroy();
    });

    it('should get screen size after connection', async () => {
      await device.connect();

      const size = await device.size();
      expect(size).toEqual({
        width: 375,
        height: 812,
      });
      expect(mockWdaClient.getWindowSize).toHaveBeenCalled();
    });

    it('should take screenshot after connection', async () => {
      await device.connect();

      const screenshot = await device.screenshotBase64();
      expect(screenshot).toContain('data:image/png;base64,');
      expect(screenshot).toContain('base64-screenshot');
      expect(mockWdaClient.takeScreenshot).toHaveBeenCalled();
    });

    it('should handle app launch with bundle ID', async () => {
      await device.connect();

      await device.launch('com.apple.Preferences');
      expect(mockWdaClient.launchApp).toHaveBeenCalledWith(
        'com.apple.Preferences',
      );
    });

    it('should terminate app by bundle ID', async () => {
      await device.connect();

      await device.terminate('com.apple.Preferences');
      expect(mockWdaClient.terminateApp).toHaveBeenCalledWith(
        'com.apple.Preferences',
      );
      expect(mockWdaClient.terminateApp).toHaveBeenCalledTimes(1);
    });

    it('should handle app terminate failure', async () => {
      mockWdaClient.terminateApp = rs
        .fn()
        .mockRejectedValue(new Error('App terminate failed'));
      await device.connect();

      await expect(device.terminate('com.invalid.app')).rejects.toThrow(
        'App terminate failed',
      );
    });

    it('should handle URL launch with HTTP URL', async () => {
      // Add openUrl method to mock
      mockWdaClient.openUrl = rs.fn().mockResolvedValue(undefined);
      await device.connect();

      await device.launch('https://www.apple.com');
      expect(mockWdaClient.openUrl).toHaveBeenCalledWith(
        'https://www.apple.com',
      );
    });

    it('should handle URL launch with custom scheme', async () => {
      // Add openUrl method to mock
      mockWdaClient.openUrl = rs.fn().mockResolvedValue(undefined);
      await device.connect();

      await device.launch('myapp://deep/link');
      expect(mockWdaClient.openUrl).toHaveBeenCalledWith('myapp://deep/link');
    });

    it('should fallback to Safari when direct URL opening fails', async () => {
      // Mock openUrl to fail, other methods to succeed
      mockWdaClient.openUrl = rs
        .fn()
        .mockRejectedValue(new Error('Direct URL failed'));
      mockWdaClient.terminateApp = rs.fn().mockResolvedValue(undefined);
      mockWdaClient.launchApp = rs.fn().mockResolvedValue(undefined);
      mockWdaClient.typeText = rs.fn().mockResolvedValue(undefined);
      mockWdaClient.pressKey = rs.fn().mockResolvedValue(undefined);
      await device.connect();

      await device.launch('https://www.example.com');

      // Should try direct URL first
      expect(mockWdaClient.openUrl).toHaveBeenCalledWith(
        'https://www.example.com',
      );
      // Then fallback to Safari
      expect(mockWdaClient.terminateApp).toHaveBeenCalledWith(
        'com.apple.mobilesafari',
      );
      expect(mockWdaClient.launchApp).toHaveBeenCalledWith(
        'com.apple.mobilesafari',
      );
      expect(mockWdaClient.dismissKeyboard).not.toHaveBeenCalled();
      expect(mockWdaClient.pressKey).toHaveBeenCalledWith('Return');
    });

    it('should perform tap operation', async () => {
      await device.connect();

      await device.tap(100, 200);
      expect(mockWdaClient.tap).toHaveBeenCalledWith(100, 200);
    });

    it('should perform swipe operation', async () => {
      await device.connect();

      await device.swipe(100, 200, 300, 400, 500);
      expect(mockWdaClient.swipe).toHaveBeenCalledWith(100, 200, 300, 400, 500);
    });

    it('should type text', async () => {
      await device.connect();

      await getInternalTextInput(device).typeText('Hello World');
      expect(mockWdaClient.typeText).toHaveBeenCalledWith('Hello World');
    });

    it('should press home button', async () => {
      await device.connect();

      await device.home();
      expect(mockWdaClient.pressHomeButton).toHaveBeenCalled();
    });

    it('should trigger app switcher', async () => {
      await device.connect();

      await device.appSwitcher();
      expect(mockWdaClient.appSwitcher).toHaveBeenCalledOnce();
      expect(mockWdaClient.swipe).not.toHaveBeenCalled();
    });

    it('should handle keyboard dismissal', async () => {
      await device.connect();

      await device.hideKeyboard();
      // Check that the request was made to dismiss keyboard
      expect(mockWdaClient.makeRequest).toBeDefined();
    });

    it('should allow size operations even when not connected (WDA handles connection)', async () => {
      // The device allows some operations that rely on WDA backend directly
      const size = await device.size();
      expect(size).toEqual({
        width: 375,
        height: 812,
      });
    });

    it('should prevent connection operations after destruction', async () => {
      await device.connect();
      await device.destroy();

      await expect(device.connect()).rejects.toThrow('destroyed');
    });
  });

  describe('Device State Management', () => {
    it('should handle destroy properly', async () => {
      await device.connect();
      await device.destroy();
      expect(mockWdaClient.deleteSession).toHaveBeenCalled();
      expect(() => device.describe()).not.toThrow();
    });

    it('should prevent connection after destroy', async () => {
      await device.destroy();
      await expect(device.connect()).rejects.toThrow('destroyed');
    });

    it('should handle multiple destroy calls gracefully', async () => {
      await device.destroy();
      await expect(device.destroy()).resolves.not.toThrow();
    });
  });

  describe('Configuration Options', () => {
    it('should respect autoDismissKeyboard setting', () => {
      const deviceWithoutAutoDismiss = new IOSDevice({
        autoDismissKeyboard: false,
      });
      expect(deviceWithoutAutoDismiss).toBeDefined();
    });

    it('should handle custom WDA port and host', () => {
      const deviceWithCustomWDA = new IOSDevice({
        wdaPort: 9100,
        wdaHost: 'remote-host',
      });
      expect(MockedWdaClient).toHaveBeenCalledWith({
        port: 9100,
        host: 'remote-host',
      });
    });
  });

  describe('Error Handling', () => {
    it('should handle WDA client creation failure', () => {
      MockedWdaClient.mockImplementation(() => {
        throw new Error('WDA client creation failed');
      });

      expect(() => new IOSDevice()).toThrow('WDA client creation failed');
    });

    it('should handle session creation timeout', async () => {
      mockWdaClient.createSession = rs.fn().mockImplementation(() => {
        return new Promise((_, reject) => {
          setTimeout(() => reject(new Error('Session creation timeout')), 100);
        });
      });

      await expect(device.connect()).rejects.toThrow(
        'Session creation timeout',
      );
    });

    it('should handle screenshot failure gracefully', async () => {
      await device.connect();
      mockWdaClient.takeScreenshot = rs
        .fn()
        .mockRejectedValue(new Error('Screenshot failed'));

      await expect(device.screenshotBase64()).rejects.toThrow(
        'Screenshot failed',
      );
    });

    it('should handle app launch failure', async () => {
      await device.connect();
      mockWdaClient.launchApp = rs
        .fn()
        .mockRejectedValue(new Error('App launch failed'));

      await expect(device.launch('com.invalid.app')).rejects.toThrow(
        'App launch failed',
      );
    });

    it('should handle tap operation failure', async () => {
      await device.connect();
      mockWdaClient.tap = rs.fn().mockRejectedValue(new Error('Tap failed'));

      await expect(device.tap(100, 200)).rejects.toThrow('Tap failed');
    });

    it('should handle text input failure', async () => {
      await device.connect();
      mockWdaClient.typeText = rs
        .fn()
        .mockRejectedValue(new Error('Type text failed'));

      await expect(
        getInternalTextInput(device).typeText('test'),
      ).rejects.toThrow('Type text failed');
    });
  });

  describe('Keyboard Management', () => {
    beforeEach(async () => {
      await device.connect();
      // Mock makeRequest for keyboard operations
      mockWdaClient.makeRequest = rs.fn().mockResolvedValue(null);
    });

    it('should handle keyboard dismissal with default strategy', async () => {
      const result = await device.hideKeyboard();
      expect(result).toBe(true);
      expect(mockWdaClient.dismissKeyboard).toHaveBeenCalledWith(undefined);
      expect(mockWdaClient.swipe).not.toHaveBeenCalled();
    });

    it('should handle keyboard dismissal failure', async () => {
      mockWdaClient.isKeyboardVisible = rs.fn().mockResolvedValue(true);
      mockWdaClient.dismissKeyboard = rs.fn().mockResolvedValue(false);

      const result = await device.hideKeyboard();
      expect(result).toBe(false);
      expect(mockWdaClient.dismissKeyboard).toHaveBeenCalledWith(undefined);
    });

    it('should verify a custom dismiss button actually hid the keyboard', async () => {
      mockWdaClient.dismissKeyboard = rs.fn().mockResolvedValue(true);

      const result = await device.hideKeyboard(['Close Keyboard']);

      expect(result).toBe(true);
      expect(mockWdaClient.dismissKeyboard).toHaveBeenCalledWith([
        'Close Keyboard',
      ]);
    });

    it('should auto-dismiss keyboard after text input when enabled', async () => {
      // Mock the WDA client before creating the device
      const mockBackend = {
        ...mockWdaClient,
        createSession: rs.fn().mockResolvedValue({ sessionId: 'test-session' }),
        typeText: rs.fn().mockResolvedValue(undefined),
        dismissKeyboard: rs.fn().mockResolvedValue(true),
        getWindowSize: rs.fn().mockResolvedValue({ width: 375, height: 812 }),
        getScreenScale: rs.fn().mockResolvedValue(2),
        swipe: rs.fn().mockResolvedValue(undefined),
        sessionInfo: { sessionId: 'test-session' }, // Ensure session info is available
      };
      MockedWdaClient.mockImplementation(() => mockBackend);

      const deviceWithAutoDismiss = new IOSDevice({
        autoDismissKeyboard: true,
      });

      await deviceWithAutoDismiss.connect();
      await getInternalTextInput(deviceWithAutoDismiss).typeText('test text');

      // Should type and synchronously dismiss through a visible keyboard button.
      expect(mockBackend.typeText).toHaveBeenCalledWith('test text');
      expect(mockBackend.dismissKeyboard).toHaveBeenCalled();
      expect(mockBackend.swipe).not.toHaveBeenCalled();
    });

    it('should continue input when auto-dismiss cannot hide the keyboard', async () => {
      mockWdaClient.dismissKeyboard = rs.fn().mockResolvedValue(false);
      const warnSpy = rs.spyOn(console, 'warn').mockImplementation(() => {});

      try {
        await expect(
          device.inputPrimitives.keyboard.typeText('test text', {
            target: { center: [30, 40] },
            replace: false,
          }),
        ).resolves.toBeUndefined();
        expect(mockWdaClient.typeText).toHaveBeenCalledWith('test text');
        expect(warnSpy).toHaveBeenCalledWith(
          '[Midscene]',
          expect.stringContaining(
            'Text input request completed, but the iOS keyboard could not be auto-dismissed',
          ),
        );

        mockWdaClient.tap.mockClear();
        await device.inputPrimitives.keyboard.keyboardPress('Enter');
        expect(mockWdaClient.tap).not.toHaveBeenCalled();
        expect(mockWdaClient.pressKey).toHaveBeenCalledWith('Enter');
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('should continue input when auto-dismiss throws', async () => {
      const transportError = new Error('WDA transport failed');
      mockWdaClient.dismissKeyboard = rs.fn().mockRejectedValue(transportError);
      const warnSpy = rs.spyOn(console, 'warn').mockImplementation(() => {});

      try {
        await expect(
          getInternalTextInput(device).typeText('test text'),
        ).resolves.toBeUndefined();
        expect(mockWdaClient.typeText).toHaveBeenCalledWith('test text');
        expect(warnSpy).toHaveBeenCalledWith(
          '[Midscene]',
          'Text input request completed, but auto-dismissing the iOS keyboard failed',
          expect.any(Error),
        );
        expect(warnSpy.mock.calls[0][2]).toMatchObject({
          cause: transportError,
        });
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('should preserve WDA dismissal errors', async () => {
      mockWdaClient.dismissKeyboard = rs
        .fn()
        .mockRejectedValue(new Error('WDA transport failed'));

      await expect(device.hideKeyboard()).rejects.toThrow(
        'Failed to hide the iOS keyboard through WDA: Error: WDA transport failed',
      );
    });
  });

  describe('Screen Operations', () => {
    beforeEach(async () => {
      await device.connect();
    });

    it('should handle different screen sizes', async () => {
      mockWdaClient.getWindowSize = rs
        .fn()
        .mockResolvedValue({ width: 1920, height: 1080 });

      const size = await device.size();
      expect(size.width).toBe(1920); // iOS returns logical pixels directly from WDA
      expect(size.height).toBe(1080);
    });

    it('should return base64 screenshot', async () => {
      const screenshot = await device.screenshotBase64();
      expect(typeof screenshot).toBe('string');
      expect(screenshot).toContain('data:image/png;base64,');
      expect(screenshot).toContain('base64-screenshot');
    });
  });

  // Regression for https://github.com/web-infra-dev/midscene/issues/2313:
  // Launch/Terminate previously used a bare z.string() paramSchema, which
  // could not be expressed as a CLI flag and forced the handler to invoke
  // z.string().parse({}), failing with "Expected string, received object".
  describe('Launch/Terminate paramSchema (issue #2313)', () => {
    it('Launch action exposes a `uri` object field', () => {
      const launchAction = device
        .actionSpace()
        .find((action) => action.name === 'Launch');
      expect(launchAction).toBeDefined();
      const shape = (launchAction!.paramSchema as any)?._def?.typeName;
      expect(shape).toBe('ZodObject');
      const uriField = (launchAction!.paramSchema as any).shape?.uri;
      expect(uriField?._def?.typeName).toBe('ZodString');
    });

    it('Terminate action exposes a `uri` object field', () => {
      const terminateAction = device
        .actionSpace()
        .find((action) => action.name === 'Terminate');
      expect(terminateAction).toBeDefined();
      const shape = (terminateAction!.paramSchema as any)?._def?.typeName;
      expect(shape).toBe('ZodObject');
      const uriField = (terminateAction!.paramSchema as any).shape?.uri;
      expect(uriField?._def?.typeName).toBe('ZodString');
    });

    it('Launch.call delegates the uri to device.launch', async () => {
      await device.connect();
      const launchAction = device
        .actionSpace()
        .find((action) => action.name === 'Launch');
      await launchAction!.call({ uri: 'com.apple.Preferences' }, {} as any);
      expect(mockWdaClient.launchApp).toHaveBeenCalledWith(
        'com.apple.Preferences',
      );
    });

    it('Launch.call rejects an empty uri', async () => {
      await device.connect();
      const launchAction = device
        .actionSpace()
        .find((action) => action.name === 'Launch');
      await expect(launchAction!.call({ uri: '' }, {} as any)).rejects.toThrow(
        'Launch requires a non-empty uri parameter',
      );
    });

    it('Terminate.call delegates the uri to device.terminate', async () => {
      await device.connect();
      const terminateAction = device
        .actionSpace()
        .find((action) => action.name === 'Terminate');
      await terminateAction!.call({ uri: 'com.apple.Preferences' }, {} as any);
      expect(mockWdaClient.terminateApp).toHaveBeenCalledWith(
        'com.apple.Preferences',
      );
    });

    it('Terminate.call rejects an empty uri', async () => {
      await device.connect();
      const terminateAction = device
        .actionSpace()
        .find((action) => action.name === 'Terminate');
      await expect(
        terminateAction!.call({ uri: '' }, {} as any),
      ).rejects.toThrow('Terminate requires a non-empty uri parameter');
    });
  });
});
