export function startUrl(raw: string) {
  const url = new URL(raw);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new Error('Expected an HTTP(S) URL without credentials');
  return url.href;
}

export async function loadChromium() {
  try {
    return (await import('playwright')).chromium;
  } catch (cause) {
    throw new Error(
      'Web recording requires Playwright: pnpm add playwright@^1.65.0 && pnpm exec playwright install chromium',
      { cause },
    );
  }
}

export async function connectToTab(
  endpoint: string,
  url: string,
  targetId?: string,
) {
  const address = new URL(endpoint);
  if (
    !['http:', 'ws:'].includes(address.protocol) ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(address.hostname) ||
    address.username ||
    address.password
  )
    throw new Error(
      '--cdp requires a local HTTP/WS endpoint without credentials',
    );
  const chromium = await loadChromium();
  const browser = await chromium.connectOverCDP(endpoint);
  try {
    const matches = [];
    for (const page of browser
      .contexts()
      .flatMap((context) => context.pages())) {
      if (page.url() !== url) continue;
      const session = await page.context().newCDPSession(page);
      try {
        const { targetInfo } = await session.send('Target.getTargetInfo');
        matches.push({ page, id: targetInfo.targetId });
      } finally {
        await session.detach();
      }
    }
    const selected = targetId
      ? matches.filter((item) => item.id === targetId)
      : matches;
    if (selected.length !== 1)
      throw new Error(
        `Expected one matching tab. Open ${url} or select --tab from: ${matches.map((item) => item.id).join(', ') || '(none)'}`,
      );
    return { browser, page: selected[0].page };
  } catch (error) {
    await browser.close().catch(() => undefined); // For connectOverCDP this disconnects, without closing the remote browser.
    throw error;
  }
}
