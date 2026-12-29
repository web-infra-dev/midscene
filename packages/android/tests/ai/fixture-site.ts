import { afterAll } from '@rstest/core';
import type ADB from 'appium-adb';
import { useSite } from '../../../../scripts/e2e/use-site';

// A physical device's loopback is separate from the test runner's.
export function useAndroidSite() {
  const siteUrl = useSite();
  let cleanup: (() => Promise<void>) | undefined;
  afterAll(async () => {
    await cleanup?.();
  });
  return async (adb: ADB, path: string) => {
    const url = siteUrl(path);
    const { port } = new URL(url);
    await adb.reversePort(port, port);
    cleanup = () => adb.removePortReverse(port);
    return url;
  };
}
