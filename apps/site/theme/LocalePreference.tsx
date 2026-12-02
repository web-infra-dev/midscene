import {
  normalizeHref,
  pathnameToRouteService,
  useLocation,
  useNavigate,
  usePage,
} from '@rspress/core/runtime';
import { useEffect, useRef } from 'react';
import {
  isSiteLanguage,
  preferenceKey,
  preferredPath,
} from './locale-preference';

export default function LocalePreference() {
  const { page } = usePage();
  const { search, hash } = useLocation();
  const navigate = useNavigate();
  const memoryPreference = useRef<string | null>(null);

  useEffect(() => {
    function rememberSelection(event: MouseEvent) {
      if (!(event.target instanceof Element)) return;
      // Both the desktop and mobile RsPress language menus use alternate links.
      const link = event.target.closest<HTMLAnchorElement>(
        '.rp-hover-group__item__link[rel~="alternate"][hreflang], .rp-nav-screen-langs-group__item[rel~="alternate"][hreflang]',
      );
      if (
        !link ||
        link.origin !== window.location.origin ||
        !isSiteLanguage(link.hreflang)
      )
        return;
      try {
        window.localStorage.setItem(preferenceKey, link.hreflang);
        memoryPreference.current = null;
      } catch {
        // Keep the choice for client-side navigation when storage is unavailable.
        memoryPreference.current = link.hreflang;
      }
    }
    document.addEventListener('click', rememberSelection, true);
    return () => document.removeEventListener('click', rememberSelection, true);
  }, []);

  useEffect(() => {
    if (
      page.pageType === '404' ||
      !page.lang ||
      /bot|spider|crawl|lighthouse/i.test(navigator.userAgent)
    )
      return;
    function applyLanguage() {
      let preference = memoryPreference.current;
      try {
        preference ??= window.localStorage.getItem(preferenceKey);
      } catch {
        // Use the in-memory choice or the browser's current language.
      }
      const target = preferredPath(
        page.routePath,
        preference,
        navigator.language,
      );
      const route = target && pathnameToRouteService(target);
      if (route) {
        navigate(
          { pathname: normalizeHref(route.path, true), search, hash },
          { replace: true },
        );
      }
    }
    function syncPreference(event: StorageEvent) {
      if (event.key === preferenceKey || event.key === null) {
        memoryPreference.current = null;
        applyLanguage();
      }
    }
    applyLanguage();
    window.addEventListener('languagechange', applyLanguage);
    window.addEventListener('storage', syncPreference);
    return () => {
      window.removeEventListener('languagechange', applyLanguage);
      window.removeEventListener('storage', syncPreference);
    };
  }, [page, search, hash, navigate]);

  return null;
}
