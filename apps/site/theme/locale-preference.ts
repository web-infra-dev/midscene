export const preferenceKey = 'rspress-preferred-locale:/';

export function isSiteLanguage(value: unknown): value is 'en' | 'zh' {
  return value === 'en' || value === 'zh';
}

export function preferredPath(
  pathname: string,
  preference: string | null,
  browserLanguage: string,
): string | undefined {
  const language = isSiteLanguage(preference)
    ? preference
    : /^zh(?:-|$)/i.test(browserLanguage)
      ? 'zh'
      : 'en';
  const isChinesePath = /^\/zh(?:\/|$)/.test(pathname);
  if ((language === 'zh') === isChinesePath) return;
  return isChinesePath ? pathname.slice(3) || '/' : `/zh${pathname}`;
}
