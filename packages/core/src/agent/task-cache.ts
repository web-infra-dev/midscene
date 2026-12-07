import assert from 'node:assert';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { TUserPrompt } from '@/ai-model';
import type { ElementCacheFeature } from '@/types';
import { getMidsceneRunSubDir } from '@midscene/shared/common';
import {
  MIDSCENE_CACHE_MAX_FILENAME_LENGTH,
  globalConfigManager,
} from '@midscene/shared/env';
import { getDebug } from '@midscene/shared/logger';
import { ifInBrowser, ifInWorker } from '@midscene/shared/utils';
import { generateHashId } from '@midscene/shared/utils';
import { replaceIllegalPathCharsAndSpace } from '@midscene/shared/utils';
import yaml from 'js-yaml';
import semver from 'semver';
import { getMidsceneVersion } from './utils';

const DEFAULT_CACHE_MAX_FILENAME_LENGTH = 200;

export const debug = getDebug('cache');
const warn = getDebug('cache', { console: true });

export interface PlanningCache {
  type: 'plan';
  prompt: TUserPrompt;
  yamlWorkflow: string;
}

export interface LocateCache {
  type: 'locate';
  prompt: TUserPrompt;
  cache?: ElementCacheFeature;
  /** @deprecated kept for backward compatibility */
  xpaths?: string[];
}

export interface MatchCacheResult<T extends PlanningCache | LocateCache> {
  cacheContent: T;
  cacheUsable: boolean;
  updateFn: (cb: (cache: T) => void) => void;
}

export type CacheFileContent = {
  midsceneVersion: string;
  cacheId: string;
  caches: Array<PlanningCache | LocateCache>;
};

const lowestSupportedMidsceneVersion = '0.16.10';
export const cacheFileExt = '.cache.yaml';

function canonicalizePromptValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizePromptValue);
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      sorted[key] = canonicalizePromptValue(record[key]);
    }
    return sorted;
  }
  return value;
}

function serializeCacheEntryYaml(entry: PlanningCache | LocateCache): string {
  return yaml.dump([entry], { lineWidth: -1 }).replace(/^(?=.)/gm, '  ');
}

function serializeCacheHeaderYaml(
  midsceneVersion: string,
  cacheId: string,
): string {
  return `${yaml.dump({ midsceneVersion, cacheId }, { lineWidth: -1 })}caches:\n`;
}

/**
 * Encapsulates YAML serialization and incremental tail-append state for a
 * single `.cache.yaml` file. Keeps entries canonically partitioned (`plan`
 * before `locate`) while appending tail entries in O(1) once the on-disk file
 * is known to be in canonical format.
 */
class TaskCacheFileStore {
  private fileSyncedWithCleanYaml = false;
  private fileHasLocateEntry = false;

  tryAppend(filePath: string, entry: PlanningCache | LocateCache): boolean {
    if (
      !this.fileSyncedWithCleanYaml ||
      (entry.type !== 'locate' && this.fileHasLocateEntry) ||
      !existsSync(filePath)
    ) {
      return false;
    }

    try {
      appendFileSync(filePath, serializeCacheEntryYaml(entry));
      if (entry.type === 'locate') {
        this.fileHasLocateEntry = true;
      }
      debug('cache appended incrementally to file: %s', filePath);
      return true;
    } catch (err) {
      this.fileSyncedWithCleanYaml = false;
      debug(
        'incremental cache append failed, falling back to full flush: %s',
        err,
      );
      return false;
    }
  }

  flush(filePath: string, cache: CacheFileContent): void {
    try {
      // Partition entries in O(N) so plan entries come before locate entries
      // while preserving relative order within each type.
      const planEntries: Array<PlanningCache | LocateCache> = [];
      const locateEntries: Array<PlanningCache | LocateCache> = [];
      for (const entry of cache.caches) {
        if (entry.type === 'plan') {
          planEntries.push(entry);
        } else {
          locateEntries.push(entry);
        }
      }

      const totalCount = planEntries.length + locateEntries.length;
      const yamlData =
        totalCount === 0
          ? yaml.dump(
              {
                midsceneVersion: cache.midsceneVersion,
                cacheId: cache.cacheId,
                caches: [],
              },
              { lineWidth: -1 },
            )
          : [
              serializeCacheHeaderYaml(cache.midsceneVersion, cache.cacheId),
              ...planEntries.map(serializeCacheEntryYaml),
              ...locateEntries.map(serializeCacheEntryYaml),
            ].join('');

      this.writeFileCreatingDir(filePath, yamlData);
      this.fileSyncedWithCleanYaml = totalCount > 0;
      this.fileHasLocateEntry = locateEntries.length > 0;
      debug('cache flushed to file: %s', filePath);
    } catch (err) {
      this.fileSyncedWithCleanYaml = false;
      warn(`write cache to file failed, path: ${filePath}, error: ${err}`);
    }
  }

  private writeFileCreatingDir(filePath: string, content: string): void {
    try {
      writeFileSync(filePath, content);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        const dir = dirname(filePath);
        mkdirSync(dir, { recursive: true });
        debug('created cache directory: %s', dir);
        writeFileSync(filePath, content);
        return;
      }
      throw err;
    }
  }
}

export class TaskCache {
  cacheId: string;

  cacheFilePath?: string;

  cache: CacheFileContent;

  isCacheResultUsed: boolean; // a flag to indicate if the cache result should be used
  cacheOriginalLength: number;

  readOnlyMode: boolean; // a flag to indicate if the cache is in read-only mode

  writeOnlyMode: boolean; // a flag to indicate if the cache is in write-only mode

  private matchedRecords: WeakSet<PlanningCache | LocateCache> = new WeakSet();

  // O(1) lookup index over `this.cache.caches[0 .. cacheOriginalLength - 1]`.
  // Built lazily and re-validated against `cacheOriginalLength` + array identity
  // so tests that mutate `cache.caches` / `cacheOriginalLength` directly stay safe.
  private lookupIndex: Map<string, { indices: number[]; cursor: number }> =
    new Map();
  private indexedOriginalLength = -1;
  private indexedCachesRef?: Array<PlanningCache | LocateCache>;

  private fileStore = new TaskCacheFileStore();

  // Per `${type}:${promptStr}`, the cache records consumed by matchCache this
  // run (most recent last). markLocateCacheStale() drains from here into
  // staleCacheRecords when the consumed entry's element is rejected by a failed
  // action. Storing object references rather than numeric indices keeps
  // tracking sound even if `cleanUnused` compacts `this.cache.caches`.
  private consumedCacheRecords: Map<
    string,
    Array<PlanningCache | LocateCache>
  > = new Map();

  // Per `${type}:${promptStr}`, consumed records whose backing element was
  // rejected (the action using it failed and the run replanned). Only these are
  // replaced in place on the re-locate; every other write appends, so
  // legitimately repeated prompts keep one entry per occurrence.
  private staleCacheRecords: Map<string, Array<PlanningCache | LocateCache>> =
    new Map();

  constructor(
    cacheId: string,
    isCacheResultUsed: boolean,
    cacheFilePath?: string,
    options: {
      readOnly?: boolean;
      writeOnly?: boolean;
      cacheDir?: string;
    } = {},
  ) {
    assert(cacheId, 'cacheId is required');
    if (
      options.cacheDir !== undefined &&
      (typeof options.cacheDir !== 'string' || !options.cacheDir.trim())
    ) {
      throw new Error('cacheDir must be a non-empty string when provided');
    }
    const cacheDir = options.cacheDir?.trim();
    let safeCacheId = replaceIllegalPathCharsAndSpace(cacheId);
    const cacheMaxFilenameLength =
      globalConfigManager.getEnvConfigValueAsNumber(
        MIDSCENE_CACHE_MAX_FILENAME_LENGTH,
      ) ?? DEFAULT_CACHE_MAX_FILENAME_LENGTH;
    if (Buffer.byteLength(safeCacheId, 'utf8') > cacheMaxFilenameLength) {
      const prefix = safeCacheId.slice(0, 32);
      const hash = generateHashId(undefined, safeCacheId);
      safeCacheId = `${prefix}-${hash}`;
    }
    this.cacheId = safeCacheId;

    this.cacheFilePath =
      ifInBrowser || ifInWorker
        ? undefined
        : cacheFilePath ||
          join(
            cacheDir || getMidsceneRunSubDir('cache'),
            `${this.cacheId}${cacheFileExt}`,
          );
    const readOnlyMode = Boolean(options?.readOnly);
    const writeOnlyMode = Boolean(options?.writeOnly);

    if (readOnlyMode && writeOnlyMode) {
      throw new Error('TaskCache cannot be both read-only and write-only');
    }

    this.isCacheResultUsed = writeOnlyMode ? false : isCacheResultUsed;
    this.readOnlyMode = readOnlyMode;
    this.writeOnlyMode = writeOnlyMode;

    let cacheContent;
    if (this.cacheFilePath && !this.writeOnlyMode) {
      cacheContent = this.loadCacheFromFile();
    }
    if (!cacheContent) {
      cacheContent = {
        midsceneVersion: getMidsceneVersion(),
        cacheId: this.cacheId,
        caches: [],
      };
    }
    this.cache = cacheContent;
    this.cacheOriginalLength = this.isCacheResultUsed
      ? this.cache.caches.length
      : 0;
  }

  private ensureLookupIndex(): void {
    if (
      this.indexedOriginalLength === this.cacheOriginalLength &&
      this.indexedCachesRef === this.cache.caches
    ) {
      return;
    }

    this.lookupIndex.clear();
    const limit = Math.min(this.cacheOriginalLength, this.cache.caches.length);
    for (let i = 0; i < limit; i++) {
      const item = this.cache.caches[i];
      const bucketKey = `${item.type}:${this.promptKey(item.prompt)}`;
      const bucket = this.lookupIndex.get(bucketKey);
      if (bucket) {
        bucket.indices.push(i);
      } else {
        this.lookupIndex.set(bucketKey, { indices: [i], cursor: 0 });
      }
    }
    this.indexedOriginalLength = this.cacheOriginalLength;
    this.indexedCachesRef = this.cache.caches;
  }

  matchCache(
    prompt: TUserPrompt,
    type: 'plan' | 'locate',
  ): MatchCacheResult<PlanningCache | LocateCache> | undefined {
    if (!this.isCacheResultUsed) {
      return undefined;
    }
    this.ensureLookupIndex();

    // Find the first unused matching cache via O(1) indexed bucket lookup.
    const promptStr = this.promptKey(prompt);
    const consumeKey = `${type}:${promptStr}`;
    const bucket = this.lookupIndex.get(consumeKey);
    if (!bucket) {
      debug('no unused cache found, type: %s, prompt: %s', type, prompt);
      return undefined;
    }

    // Advance cursor past already-consumed entries only; never skip over an
    // unconsumed entry whose `promptKey` collided with a non-equal prompt.
    while (bucket.cursor < bucket.indices.length) {
      const headItem = this.cache.caches[bucket.indices[bucket.cursor]];
      if (!headItem || this.matchedRecords.has(headItem)) {
        bucket.cursor += 1;
      } else {
        break;
      }
    }

    for (let pos = bucket.cursor; pos < bucket.indices.length; pos++) {
      const i = bucket.indices[pos];
      const item = this.cache.caches[i];

      if (
        item &&
        item.type === type &&
        !this.matchedRecords.has(item) &&
        (typeof prompt === 'string'
          ? item.prompt === prompt
          : isDeepStrictEqual(item.prompt, prompt))
      ) {
        if (item.type === 'locate') {
          const locateItem = item as LocateCache;
          if (!locateItem.cache && Array.isArray(locateItem.xpaths)) {
            locateItem.cache = { xpaths: locateItem.xpaths };
          }
          if ('xpaths' in locateItem) {
            locateItem.xpaths = undefined;
          }
        }
        this.matchedRecords.add(item);
        if (pos === bucket.cursor) {
          bucket.cursor += 1;
        }
        const consumed = this.consumedCacheRecords.get(consumeKey) ?? [];
        consumed.push(item);
        this.consumedCacheRecords.set(consumeKey, consumed);
        debug(
          'cache found and marked as used, type: %s, prompt: %s, index: %d',
          type,
          prompt,
          i,
        );
        return {
          cacheContent: item,
          cacheUsable: true,
          updateFn: (cb: (cache: PlanningCache | LocateCache) => void) => {
            debug(
              'will call updateFn to update cache, type: %s, prompt: %s, index: %d',
              type,
              prompt,
              i,
            );
            cb(item);

            if (this.readOnlyMode) {
              debug(
                'read-only mode, cache updated in memory but not flushed to file',
              );
              return;
            }

            debug(
              'cache updated, will flush to file, type: %s, prompt: %s, index: %d',
              type,
              prompt,
              i,
            );
            this.flushCacheToFile();
          },
        };
      }
    }
    debug('no unused cache found, type: %s, prompt: %s', type, prompt);
    return undefined;
  }

  matchPlanCache(
    prompt: TUserPrompt,
  ): MatchCacheResult<PlanningCache> | undefined {
    const result = this.matchCache(prompt, 'plan') as
      | MatchCacheResult<PlanningCache>
      | undefined;
    if (!result) return undefined;
    // Guard against stale cache files written before the write-side fix
    const yamlWorkflow = result.cacheContent.yamlWorkflow;
    if (!yamlWorkflow?.trim()) {
      debug(
        'plan cache matched but yamlWorkflow is empty, treat as cache miss',
      );
      return {
        ...result,
        cacheUsable: false,
      };
    }
    try {
      const parsed = yaml.load(yamlWorkflow) as any;
      const hasNonEmptyFlow = parsed?.tasks?.some(
        (task: any) => Array.isArray(task.flow) && task.flow.length > 0,
      );
      if (!hasNonEmptyFlow) {
        debug('plan cache matched but flow is empty, treat as cache miss');
        return {
          ...result,
          cacheUsable: false,
        };
      }
    } catch {
      debug(
        'plan cache matched but yamlWorkflow is invalid, treat as cache miss',
      );
      return {
        ...result,
        cacheUsable: false,
      };
    }
    return result;
  }

  matchLocateCache(
    prompt: TUserPrompt,
  ): MatchCacheResult<LocateCache> | undefined {
    return this.matchCache(prompt, 'locate') as
      | MatchCacheResult<LocateCache>
      | undefined;
  }

  appendCache(cache: PlanningCache | LocateCache) {
    debug('will append cache', cache);
    this.cache.caches.push(cache);

    if (this.readOnlyMode) {
      debug('read-only mode, cache appended to memory but not flushed to file');
      return;
    }

    if (
      this.cacheFilePath &&
      this.fileStore.tryAppend(this.cacheFilePath, cache)
    ) {
      return;
    }

    this.flushCacheToFile();
  }

  loadCacheFromFile() {
    const cacheFile = this.cacheFilePath;
    assert(cacheFile, 'cache file path is required');

    if (!existsSync(cacheFile)) {
      debug('no cache file found, path: %s', cacheFile);
      return undefined;
    }

    // detect old cache file
    const jsonTypeCacheFile = cacheFile.replace(cacheFileExt, '.json');
    if (existsSync(jsonTypeCacheFile) && this.isCacheResultUsed) {
      console.warn(
        `An outdated cache file from an earlier version of Midscene has been detected. Since version 0.17, we have implemented an improved caching strategy. Please delete the old file located at: ${jsonTypeCacheFile}.`,
      );
      return undefined;
    }

    try {
      const data = readFileSync(cacheFile, 'utf8');
      const jsonData = yaml.load(data) as CacheFileContent;

      const version = getMidsceneVersion();
      if (!version) {
        debug('no midscene version info, will not read cache from file');
        return undefined;
      }

      if (
        semver.lt(jsonData.midsceneVersion, lowestSupportedMidsceneVersion) &&
        !jsonData.midsceneVersion.includes('beta') // for internal test
      ) {
        console.warn(
          `You are using an old version of Midscene cache file, and we cannot match any info from it. Starting from Midscene v0.17, we changed our strategy to use xpath for cache info, providing better performance.\nPlease delete the existing cache and rebuild it. Sorry for the inconvenience.\ncache file: ${cacheFile}`,
        );
        return undefined;
      }

      debug(
        'cache loaded from file, path: %s, cache version: %s, record length: %s',
        cacheFile,
        jsonData.midsceneVersion,
        jsonData.caches.length,
      );
      jsonData.midsceneVersion = getMidsceneVersion(); // update the version
      return jsonData;
    } catch (err) {
      debug(
        'cache file exists but load failed, path: %s, error: %s',
        cacheFile,
        err,
      );
      return undefined;
    }
  }

  flushCacheToFile(options?: { cleanUnused?: boolean }) {
    const version = getMidsceneVersion();
    if (!version) {
      debug('no midscene version info, will not write cache to file');
      return;
    }

    if (!this.cacheFilePath) {
      debug('no cache file path, will not write cache to file');
      return;
    }

    // Clean unused caches if requested
    if (options?.cleanUnused) {
      // Skip cleaning in write-only mode or when cache is not used
      if (this.isCacheResultUsed) {
        const originalLength = this.cache.caches.length;
        let keptOriginalCount = 0;

        // Filter: keep used caches and newly added caches
        this.cache.caches = this.cache.caches.filter((item, index) => {
          const isUsed = this.matchedRecords.has(item);
          const isNew = index >= this.cacheOriginalLength;
          if (isUsed && !isNew) {
            keptOriginalCount += 1;
          }
          return isUsed || isNew;
        });
        this.cacheOriginalLength = keptOriginalCount;
        this.indexedOriginalLength = -1;

        const removedCount = originalLength - this.cache.caches.length;
        if (removedCount > 0) {
          debug('cleaned %d unused cache record(s)', removedCount);
        } else {
          debug('no unused cache to clean');
        }
      } else {
        debug('skip cleaning: cache is not used for reading');
      }
    }

    this.fileStore.flush(this.cacheFilePath, this.cache);
  }

  // Single source of truth for turning a prompt into a stable string key.
  // matchCache and updateOrAppendCacheRecord must agree on this, otherwise a
  // consumed entry can never be found again for in-place replacement.
  private promptKey(prompt: TUserPrompt): string {
    return typeof prompt === 'string'
      ? prompt
      : JSON.stringify(canonicalizePromptValue(prompt));
  }

  // Copy the mutable payload of `newRecord` into an existing cache entry.
  // Shared by the live-record update path and replaceCacheRecord so the field
  // list lives in exactly one place. Caller guarantees same `type`.
  private applyRecordInto(
    target: PlanningCache | LocateCache,
    newRecord: PlanningCache | LocateCache,
  ) {
    if (newRecord.type === 'plan') {
      (target as PlanningCache).yamlWorkflow = newRecord.yamlWorkflow;
    } else {
      const locateCache = target as LocateCache;
      locateCache.cache = newRecord.cache;
      if ('xpaths' in locateCache) {
        locateCache.xpaths = undefined;
      }
    }
  }

  updateOrAppendCacheRecord(
    newRecord: PlanningCache | LocateCache,
    cachedRecord?: MatchCacheResult<PlanningCache | LocateCache>,
  ) {
    if (cachedRecord) {
      // update existing record
      cachedRecord.updateFn((cache) => {
        this.applyRecordInto(cache, newRecord);
      });
    } else {
      // No live MatchCacheResult was passed. This is either a genuine first-time
      // miss or a replanning re-locate after the previously matched entry was
      // rejected. Only replace an entry that was explicitly marked stale (its
      // element caused a failed action); otherwise append. Without this gate a
      // legitimately repeated prompt — located more times than it has cached
      // entries — would overwrite a still-valid entry instead of appending.
      const consumeKey = `${newRecord.type}:${this.promptKey(newRecord.prompt)}`;
      const staleRecord = this.staleCacheRecords.get(consumeKey)?.pop();
      if (staleRecord && this.cache.caches.includes(staleRecord)) {
        debug(
          'replacing stale cache entry in place, type: %s, prompt: %s',
          newRecord.type,
          newRecord.prompt,
        );
        this.replaceCacheRecord(staleRecord, newRecord);
      } else {
        this.appendCache(newRecord);
      }
    }
  }

  /**
   * Mark the most recently consumed locate cache entry for `prompt` as stale.
   * Call this when an action that used the cache-hit element failed and the run
   * is about to replan: the subsequent re-locate then replaces this entry in
   * place instead of appending a duplicate, which would otherwise be matched
   * first on the next run and re-trigger replanning forever (#2529).
   *
   * No-op when nothing was consumed for the prompt, so a plain first-time miss
   * (and any repeated prompt that never failed) still appends normally.
   */
  markLocateCacheStale(prompt: TUserPrompt) {
    const consumeKey = `locate:${this.promptKey(prompt)}`;
    const record = this.consumedCacheRecords.get(consumeKey)?.pop();
    if (!record) {
      return;
    }
    const stale = this.staleCacheRecords.get(consumeKey) ?? [];
    stale.push(record);
    this.staleCacheRecords.set(consumeKey, stale);
    debug('marked locate cache entry as stale, prompt: %s', prompt);
  }

  private replaceCacheRecord(
    target: PlanningCache | LocateCache,
    newRecord: PlanningCache | LocateCache,
  ) {
    // Consumed records are recorded per `${type}:${prompt}` in matchCache,
    // which only stores entries whose `item.type === type`, so the target must
    // share newRecord's type. Assert it to make the invariant explicit and fail
    // fast.
    assert(
      target.type === newRecord.type,
      `cache record type mismatch on replace: expected ${newRecord.type}, got ${target.type}`,
    );
    this.applyRecordInto(target, newRecord);

    if (this.readOnlyMode) {
      debug('read-only mode, cache replaced in memory but not flushed to file');
      return;
    }

    this.flushCacheToFile();
  }
}
