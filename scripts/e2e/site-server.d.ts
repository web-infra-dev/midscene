export const siteRoot: string;
export function startSite(host?: string): Promise<{
  origin: string;
  stop(): Promise<void>;
}>;
export function registerSite(
  hooks: {
    beforeAll(setup: () => Promise<void>): void;
    afterAll(teardown: () => Promise<void>): void;
  },
  host?: string,
): (path: string) => string;
