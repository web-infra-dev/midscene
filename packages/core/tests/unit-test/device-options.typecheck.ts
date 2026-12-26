// Checked by type-check:tests. These contracts have no runtime behavior.
import type {
  AndroidDeviceInputOpt,
  AndroidDeviceOpt,
  HarmonyDeviceInputOpt,
  HarmonyDeviceOpt,
  IOSDeviceInputOpt,
  IOSDeviceOpt,
} from '@/device';
import type {
  MidsceneYamlScriptAndroidEnv,
  MidsceneYamlScriptIOSEnv,
} from '@/yaml';

export const androidOptions: AndroidDeviceOpt = {
  androidAdbPath: '/custom/path/to/adb',
  remoteAdbHost: '192.168.1.100',
  remoteAdbPort: 5037,
  imeStrategy: 'yadb-for-non-ascii',
  screenshotStrategy: 'auto',
  displayId: 1,
  usePhysicalDisplayIdForScreenshot: true,
  usePhysicalDisplayIdForDisplayLookup: true,
  exposeRunAdbShellAction: false,
  screenshotResizeScale: 0.5,
  minScreenshotBufferSize: 4096,
  alwaysRefreshScreenInfo: true,
  autoDismissKeyboard: true,
  keyboardDismissStrategy: 'esc-first',
};
export const partialAndroidOptions: Partial<AndroidDeviceOpt> = {
  androidAdbPath: '/custom/path/to/adb',
};
export const androidInputOptions: AndroidDeviceInputOpt = {
  autoDismissKeyboard: true,
  keyboardDismissStrategy: 'back-first',
  keyboardTypeDelay: 20,
  inputStrategy: 'sequential',
};

export const iosOptions: IOSDeviceOpt = {
  iOSDeviceClassOverride: '@private-package/ios',
  wdaPort: 8100,
  wdaHost: 'localhost',
  sessionId: 'external-session-id',
  autoDismissKeyboard: true,
};
// @ts-expect-error iOS devices are selected through the WDA endpoint
export const unsupportedIOSDeviceId: IOSDeviceOpt = { deviceId: 'device-id' };
// @ts-expect-error IOSDevice is always backed by WebDriverAgent
export const unsupportedIOSWDAFlag: IOSDeviceOpt = { useWDA: true };
export const partialIOSOptions: Partial<IOSDeviceOpt> = { wdaPort: 8100 };
export const documentedIOSOverride: IOSDeviceOpt = {
  iOSDeviceClassOverride: '@private-package/ios',
};
export const iosInputOptions: IOSDeviceInputOpt = {
  autoDismissKeyboard: true,
  keyboardTypeDelay: 20,
  inputStrategy: 'bulk',
};

export const harmonyOptions: HarmonyDeviceOpt = {
  hdcPath: '/custom/path/to/hdc',
  autoDismissKeyboard: true,
  keyboardDismissStrategy: 'esc-first',
  screenshotResizeScale: 0.5,
};
export const harmonyInputOptions: HarmonyDeviceInputOpt = {
  autoDismissKeyboard: true,
  keyboardDismissStrategy: 'back-first',
  keyboardTypeDelay: 20,
  inputStrategy: 'legacy',
};

export const yamlAndroidConfig: MidsceneYamlScriptAndroidEnv = {
  deviceId: 'emulator-5554',
  androidAdbPath: '/custom/path/to/adb',
  remoteAdbHost: '192.168.1.100',
  remoteAdbPort: 5037,
  imeStrategy: 'yadb-for-non-ascii',
  screenshotStrategy: 'always-yadb',
  displayId: 1,
  usePhysicalDisplayIdForScreenshot: true,
  usePhysicalDisplayIdForDisplayLookup: true,
  exposeRunAdbShellAction: false,
  screenshotResizeScale: 0.5,
  minScreenshotBufferSize: 4096,
  alwaysRefreshScreenInfo: true,
  autoDismissKeyboard: true,
  keyboardDismissStrategy: 'esc-first',
  launch: 'com.example.app',
  output: './output',
  unstableLogContent: true,
};
export const invalidYamlAndroidConfig: MidsceneYamlScriptAndroidEnv = {
  // @ts-expect-error customActions are only supported by the SDK device options
  customActions: [],
};
export const yamlIOSConfig: MidsceneYamlScriptIOSEnv = {
  iOSDeviceClassOverride: '@private-package/ios',
  wdaPort: 8100,
  wdaHost: 'localhost',
  sessionId: 'external-session-id',
  autoDismissKeyboard: true,
  launch: 'com.example.app',
  output: './output',
  unstableLogContent: true,
};
export const invalidYamlIOSConfig: MidsceneYamlScriptIOSEnv = {
  // @ts-expect-error customActions are only supported by the SDK device options
  customActions: [],
};
export const minimalAndroidConfig: MidsceneYamlScriptAndroidEnv = {
  deviceId: 'test-device',
};
export const minimalIOSConfig: MidsceneYamlScriptIOSEnv = { wdaPort: 8100 };

export const spreadYamlAndroidOptions: Partial<AndroidDeviceOpt> = {
  ...yamlAndroidConfig,
};

export const validImeStrategies: AndroidDeviceOpt['imeStrategy'][] = [
  'always-yadb',
  'yadb-for-non-ascii',
  undefined,
];
export const validKeyboardDismissStrategies: AndroidDeviceOpt['keyboardDismissStrategy'][] =
  ['esc-first', 'back-first', undefined];
export const validScreenshotStrategies: AndroidDeviceOpt['screenshotStrategy'][] =
  ['auto', 'always-yadb', undefined];
// @ts-expect-error unsupported screenshot strategy
export const invalidScreenshotString: AndroidDeviceOpt['screenshotStrategy'] =
  'invalid';
// @ts-expect-error screenshot strategy must be a string or undefined
export const invalidScreenshotNumber: AndroidDeviceOpt['screenshotStrategy'] = 123;
