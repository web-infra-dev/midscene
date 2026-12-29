import { afterAll } from '@rstest/core';
import { useSite } from '../../../../scripts/e2e/use-site';
import type { HdcClient } from '../../src/hdc';

export function useHarmonySite() {
  const host = process.env.MIDSCENE_FIXTURE_HOST;
  const siteUrl = useSite(host);
  let cleanup: (() => Promise<string>) | undefined;
  afterAll(async () => {
    await cleanup?.();
  });
  return async (hdc: HdcClient, path: string) => {
    const url = siteUrl(path);
    if (!host) {
      const endpoint = `tcp:${new URL(url).port}`;
      const result = await hdc.exec('rport', endpoint, endpoint);
      if (/fail|error/i.test(result)) throw new Error(result);
      cleanup = () => hdc.exec('fport', 'rm', endpoint, endpoint);
    }
    return url;
  };
}
