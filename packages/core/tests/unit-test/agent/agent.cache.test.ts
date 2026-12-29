import fs from 'node:fs';
import path from 'node:path';
import { Agent as PageAgent } from '@/agent';
import { getMidsceneRunSubDir } from '@midscene/shared/common';
import { globalConfigManager } from '@midscene/shared/env';
import { beforeEach, describe, expect, it, rs } from '@rstest/core';
import { mockPage, mockedModelConfig } from './agent-fixture';
describe('PageAgent cache configuration', () => {
  beforeEach(() => {
    rs.clearAllMocks();
  });

  describe('new cache object API', () => {
    it('should throw error for cache: true (no longer supported)', () => {
      expect(() => {
        new PageAgent(mockPage, {
          cache: true,
          modelConfig: mockedModelConfig,
        });
      }).toThrow('cache: true requires an explicit cache ID');
    });

    it('should handle cache: false (disabled)', () => {
      const agent = new PageAgent(mockPage, {
        cache: false,
        modelConfig: mockedModelConfig,
      });

      expect(agent.taskCache).toBeUndefined();
    });

    it('should throw error for cache: { strategy: "read-only" } without id', () => {
      expect(() => {
        new PageAgent(mockPage, {
          cache: { strategy: 'read-only', id: undefined as unknown as string },
          modelConfig: mockedModelConfig,
        });
      }).toThrow('cache configuration requires an explicit id');
    });

    it('should handle cache: { id: "custom-id" } with default read-write strategy', () => {
      const agent = new PageAgent(mockPage, {
        cache: { id: 'custom-cache-id' },
        modelConfig: mockedModelConfig,
      });

      expect(agent.taskCache).toBeDefined();
      expect(agent.taskCache?.isCacheResultUsed).toBe(true);
      expect(agent.taskCache?.readOnlyMode).toBe(false);
      expect(agent.taskCache?.cacheId).toBe('custom-cache-id');
    });

    it('should throw error for cache: { strategy: "invalid" }', () => {
      expect(() => {
        new PageAgent(mockPage, {
          cache: {
            // @ts-expect-error invalid strategy provided intentionally for runtime validation
            strategy: 'invalid',
            id: 'invalid-strategy-cache',
          },
          modelConfig: mockedModelConfig,
        });
      }).toThrow(
        'cache.strategy must be one of "read-only", "read-write", "write-only"',
      );
    });

    it('should handle cache: { strategy: "read-write", id: "custom-id" }', () => {
      const agent = new PageAgent(mockPage, {
        cache: {
          strategy: 'read-write',
          id: 'custom-readwrite-cache',
        },
        modelConfig: mockedModelConfig,
      });

      expect(agent.taskCache).toBeDefined();
      expect(agent.taskCache?.isCacheResultUsed).toBe(true);
      expect(agent.taskCache?.readOnlyMode).toBe(false);
      expect(agent.taskCache?.cacheId).toBe('custom-readwrite-cache');
    });

    it('should handle cache: { strategy: "read-only", id: "custom-id" }', () => {
      const agent = new PageAgent(mockPage, {
        cache: {
          strategy: 'read-only',
          id: 'custom-readonly-cache',
        },
        modelConfig: mockedModelConfig,
      });

      expect(agent.taskCache).toBeDefined();
      expect(agent.taskCache?.isCacheResultUsed).toBe(true);
      expect(agent.taskCache?.readOnlyMode).toBe(true);
      expect(agent.taskCache?.cacheId).toBe('custom-readonly-cache');
    });

    it('should handle cache: { strategy: "write-only", id: "custom-id" }', () => {
      const agent = new PageAgent(mockPage, {
        cache: {
          strategy: 'write-only',
          id: 'custom-writeonly-cache',
        },
        modelConfig: mockedModelConfig,
      });

      expect(agent.taskCache).toBeDefined();
      expect(agent.taskCache?.isCacheResultUsed).toBe(false);
      expect(agent.taskCache?.readOnlyMode).toBe(false);
      expect(agent.taskCache?.writeOnlyMode).toBe(true);
      expect(agent.taskCache?.cacheId).toBe('custom-writeonly-cache');
    });

    it('should place cache file under provided dir without changing log/report dirs', async () => {
      const cacheDir = path.join(
        process.cwd(),
        'tmp-custom-cache-dir',
        `${Date.now()}`,
      );
      const logDir = getMidsceneRunSubDir('log');
      const reportDir = getMidsceneRunSubDir('report');
      try {
        const agent = new PageAgent(mockPage, {
          cache: {
            id: 'custom-cache-dir-id',
            cacheDir: ` ${cacheDir} `,
          },
          modelConfig: mockedModelConfig,
        });

        expect(agent.taskCache).toBeDefined();
        const cacheFilePath = agent.taskCache?.cacheFilePath;
        expect(cacheFilePath).toBe(
          path.join(cacheDir, 'custom-cache-dir-id.cache.yaml'),
        );
        expect(getMidsceneRunSubDir('log')).toBe(logDir);
        expect(getMidsceneRunSubDir('report')).toBe(reportDir);
        expect(path.relative(cacheDir, logDir)).toMatch(/^\.\./);
        expect(path.relative(cacheDir, reportDir)).toMatch(/^\.\./);

        await agent.flushCache({ cleanUnused: false });
        expect(fs.existsSync(cacheFilePath!)).toBe(true);
      } finally {
        if (fs.existsSync(cacheDir)) {
          fs.rmSync(cacheDir, { recursive: true, force: true });
        }
      }
    });

    it('should throw error for empty cache dir', () => {
      expect(() => {
        new PageAgent(mockPage, {
          cache: {
            id: 'custom-cache-id',
            cacheDir: '  ',
          },
          modelConfig: mockedModelConfig,
        });
      }).toThrow('cache.cacheDir must be a non-empty string when provided');
    });

    it('should throw error for non-string cache dir', () => {
      expect(() => {
        new PageAgent(mockPage, {
          cache: {
            id: 'custom-cache-id',
            cacheDir: 123 as any,
          },
          modelConfig: mockedModelConfig,
        });
      }).toThrow('cache.cacheDir must be a non-empty string when provided');
    });

    it('should throw error for cache: true even with testId', () => {
      expect(() => {
        new PageAgent(mockPage, {
          testId: 'my-test-case',
          cache: true,
          modelConfig: mockedModelConfig,
        });
      }).toThrow('cache: true requires an explicit cache ID');
    });
  });

  describe('backward compatibility with cacheId', () => {
    it('should work with cacheId when MIDSCENE_CACHE=true', () => {
      const globalConfigSpy = rs
        .spyOn(globalConfigManager, 'getEnvConfigInBoolean')
        .mockReturnValue(true);

      const agent = new PageAgent(mockPage, {
        cacheId: 'legacy-cache-id',
        modelConfig: mockedModelConfig,
      });

      expect(agent.taskCache).toBeDefined();
      expect(agent.taskCache?.isCacheResultUsed).toBe(true);
      expect(agent.taskCache?.readOnlyMode).toBe(false);
      expect(agent.taskCache?.cacheId).toBe('legacy-cache-id');

      globalConfigSpy.mockRestore();
    });

    it('should not create cache with cacheId when MIDSCENE_CACHE=false', () => {
      const globalConfigSpy = rs
        .spyOn(globalConfigManager, 'getEnvConfigInBoolean')
        .mockReturnValue(false);

      const agent = new PageAgent(mockPage, {
        cacheId: 'legacy-cache-id',
        modelConfig: mockedModelConfig,
      });

      expect(agent.taskCache).toBeUndefined();

      globalConfigSpy.mockRestore();
    });

    it('should prefer new cache config over cacheId', () => {
      const globalConfigSpy = rs
        .spyOn(globalConfigManager, 'getEnvConfigInBoolean')
        .mockReturnValue(true);

      const agent = new PageAgent(mockPage, {
        cacheId: 'legacy-cache-id', // Should be ignored
        cache: { id: 'new-cache-id' },
        modelConfig: mockedModelConfig,
      });

      expect(agent.taskCache).toBeDefined();
      expect(agent.taskCache?.cacheId).toBe('new-cache-id');

      globalConfigSpy.mockRestore();
    });
  });

  describe('flushCache method', () => {
    it('should throw error when cache is not configured', async () => {
      const agent = new PageAgent(mockPage, {
        cache: false,
        modelConfig: mockedModelConfig,
      });

      await expect(agent.flushCache({ cleanUnused: false })).rejects.toThrow(
        'Cache is not configured',
      );
    });

    it('should work with cleanUnused parameter', async () => {
      const agent = new PageAgent(mockPage, {
        cache: { strategy: 'read-only', id: 'flush-test' },
        modelConfig: mockedModelConfig,
      });

      // Mock the flushCacheToFile method
      const flushSpy = rs.spyOn(agent.taskCache!, 'flushCacheToFile');

      await agent.flushCache({ cleanUnused: true });

      expect(flushSpy).toHaveBeenCalledWith({ cleanUnused: true });
    });

    it('should work in read-only mode', async () => {
      const agent = new PageAgent(mockPage, {
        cache: { strategy: 'read-only', id: 'flush-test' },
        modelConfig: mockedModelConfig,
      });

      // Mock the flushCacheToFile method
      const flushSpy = rs.spyOn(agent.taskCache!, 'flushCacheToFile');

      await agent.flushCache({ cleanUnused: false });

      expect(flushSpy).toHaveBeenCalledWith({ cleanUnused: false });
    });

    it('should throw error for cache: true without explicit ID', () => {
      expect(() => {
        new PageAgent(mockPage, {
          cache: true, // Not supported anymore
          modelConfig: mockedModelConfig,
        });
      }).toThrow('cache: true requires an explicit cache ID');
    });
  });
});
