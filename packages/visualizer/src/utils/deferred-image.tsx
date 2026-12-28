import type React from 'react';
import { useEffect, useRef, useState } from 'react';

export const DEFERRED_DELTA_IMAGE_PREFIX = 'midscene-delta:';

export interface DeferredImageResolver {
  getCachedUrl(src: string): string | undefined;
  resolveUrl(src: string, options?: { signal?: AbortSignal }): Promise<string>;
  prefetchUrls?(srcs: readonly string[]): void;
  pin?(src: string): void;
  unpin?(src: string): void;
}

let activeResolver: DeferredImageResolver | null = null;

export function isDeferredImageUrl(src: string | undefined): src is string {
  return typeof src === 'string' && src.startsWith(DEFERRED_DELTA_IMAGE_PREFIX);
}

export function registerDeferredImageResolver(
  resolver: DeferredImageResolver | null,
): void {
  activeResolver = resolver;
}

export function getCachedDeferredImageUrl(
  src: string | undefined,
): string | undefined {
  if (!src) return undefined;
  if (!isDeferredImageUrl(src)) return src;
  return activeResolver?.getCachedUrl(src);
}

export async function resolveDeferredImageUrl(
  src: string,
  options?: { signal?: AbortSignal },
): Promise<string> {
  if (!isDeferredImageUrl(src)) return src;
  if (!activeResolver) {
    throw new Error(`Deferred image resolver is not registered for "${src}"`);
  }
  return await activeResolver.resolveUrl(src, options);
}

export function prefetchDeferredImageUrls(srcs: readonly string[]): void {
  if (!activeResolver?.prefetchUrls || srcs.length === 0) return;
  const deferred = srcs.filter((s) => isDeferredImageUrl(s));
  if (deferred.length > 0) {
    activeResolver.prefetchUrls(deferred);
  }
}

export interface UseResolvedImageSrcOptions {
  /** Keep showing the previous resolved image while the next deferred frame decodes. */
  keepPreviousOnLoad?: boolean;
  /** Defer decoding until `enabled` is true (e.g. when near viewport). */
  enabled?: boolean;
}

export function useResolvedImageSrc(
  src: string | undefined,
  options?: UseResolvedImageSrcOptions,
): string | undefined {
  const keepPrevious = options?.keepPreviousOnLoad ?? false;
  const enabled = options?.enabled ?? true;

  const syncUrl = !src
    ? undefined
    : !isDeferredImageUrl(src)
      ? src
      : activeResolver?.getCachedUrl(src);

  const [asyncResolved, setAsyncResolved] = useState<{
    src: string;
    url: string;
  } | null>(null);

  const lastGoodUrlRef = useRef<string | undefined>(syncUrl);
  if (syncUrl) {
    lastGoodUrlRef.current = syncUrl;
  } else if (asyncResolved && asyncResolved.src === src) {
    lastGoodUrlRef.current = asyncResolved.url;
  }

  useEffect(() => {
    if (!src || !isDeferredImageUrl(src) || !enabled) return;

    const resolver = activeResolver;
    if (!resolver) return;

    resolver.pin?.(src);
    const cached = resolver.getCachedUrl(src);
    if (cached) {
      setAsyncResolved((prev) =>
        prev?.src === src && prev.url === cached ? prev : { src, url: cached },
      );
      return () => {
        resolver.unpin?.(src);
      };
    }

    const controller = new AbortController();
    let active = true;
    resolver
      .resolveUrl(src, { signal: controller.signal })
      .then((url) => {
        if (!active) return;
        lastGoodUrlRef.current = url;
        setAsyncResolved({ src, url });
      })
      .catch(() => {
        // Ignore aborts and per-frame decode errors so the rest of the report remains usable
      });

    return () => {
      active = false;
      controller.abort();
      resolver.unpin?.(src);
    };
  }, [src, enabled]);

  if (!src) return undefined;
  if (syncUrl) return syncUrl;
  if (asyncResolved && asyncResolved.src === src) return asyncResolved.url;
  return keepPrevious ? lastGoodUrlRef.current : undefined;
}

export type DeferredImageProps = React.ImgHTMLAttributes<HTMLImageElement> & {
  keepPreviousOnLoad?: boolean;
  lazyDecode?: boolean;
};

/**
 * Drop-in `<img>` that transparently resolves deferred delta report images on demand.
 * Non-deferred URLs render identically to a plain `<img>` with zero overhead.
 */
export const DeferredImage: React.FC<DeferredImageProps> = ({
  src,
  alt = '',
  keepPreviousOnLoad = false,
  lazyDecode = false,
  ...rest
}) => {
  const containerRef = useRef<HTMLImageElement | null>(null);
  const needsIntersection =
    lazyDecode &&
    isDeferredImageUrl(src) &&
    typeof IntersectionObserver === 'function';
  const [inView, setInView] = useState(!needsIntersection);

  useEffect(() => {
    if (!needsIntersection) {
      setInView(true);
      return;
    }
    const el = containerRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin: '240px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [needsIntersection, src]);

  const resolvedSrc = useResolvedImageSrc(src, {
    keepPreviousOnLoad,
    enabled: inView,
  });

  if (!resolvedSrc && isDeferredImageUrl(src)) {
    // Render an empty placeholder img without an unresolvable custom protocol src
    return <img ref={containerRef} {...rest} alt={alt} src={undefined} />;
  }

  return <img ref={containerRef} {...rest} alt={alt} src={resolvedSrc} />;
};
