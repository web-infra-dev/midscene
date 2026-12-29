import { afterEach, expect, it, rs } from '@rstest/core';

async function loadStore(saved: string | null) {
  const storage = {
    getItem: (key: string) =>
      key === 'midscene-playback-speed' ? saved : null,
    setItem: rs.fn(),
  };
  rs.stubGlobal('window', { location: { search: '', href: '' } });
  rs.stubGlobal('localStorage', storage);
  rs.resetModules();
  const { useGlobalPreference: store } = await import('../src/store/store');
  return { store, storage };
}

afterEach(() => {
  rs.unstubAllGlobals();
});

it.each([0.5, 1, 1.5, 2] as const)(
  'restores and persists speed %s',
  async (speed) => {
    const { store, storage } = await loadStore(String(speed));
    expect(store.getState().playbackSpeed).toBe(speed);
    const next = speed === 2 ? 1 : 2;
    store.getState().setPlaybackSpeed(next);
    expect(store.getState().playbackSpeed).toBe(next);
    expect(storage.setItem).toHaveBeenCalledWith(
      'midscene-playback-speed',
      String(next),
    );
  },
);

it.each([null, 'invalid', '0', '0.25', '3', '-1', '1.2'])(
  'defaults to normal speed for %s',
  async (saved) => {
    const { store } = await loadStore(saved);
    expect(store.getState().playbackSpeed).toBe(1);
  },
);
