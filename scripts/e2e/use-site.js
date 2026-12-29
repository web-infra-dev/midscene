import { afterAll, beforeAll } from '@rstest/core';
import { registerSite } from './site-server';

export function useSite(host) {
  return registerSite({ beforeAll, afterAll }, host);
}

export function useDeviceSite() {
  return useSite(process.env.MIDSCENE_FIXTURE_HOST);
}
