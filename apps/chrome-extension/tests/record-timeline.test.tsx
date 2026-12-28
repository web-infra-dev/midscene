/** @rstest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, rs } from '@rstest/core';
import { App } from 'antd';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { RecordTimeline } from '../../../packages/recorder/src/RecordTimeline';
import type { RecordedEvent } from '../../../packages/recorder/src/recorder';

const event = (hashId: string): RecordedEvent => ({
  type: 'click',
  timestamp: 123,
  hashId,
  pageInfo: { width: 1024, height: 720 },
});

describe('RecordTimeline event details', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const card = (index: number) =>
    container.querySelectorAll<HTMLElement>('.record-timeline-event-card')[
      index
    ];

  beforeEach(() => {
    rs.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    rs.unstubAllGlobals();
  });

  it('toggles only the clicked row, keeping details current when events change', () => {
    const onEventClick = rs.fn();
    const readOther = rs.fn();
    const first = event('first');
    const second = event('second');
    const other = {
      ...event('other'),
      get type() {
        readOther();
        return 'click' as const;
      },
    };
    const render = (events: RecordedEvent[]) =>
      act(() => {
        root.render(
          <RecordTimeline
            events={events}
            onEventClick={onEventClick}
            variant="chrome-extension"
          />,
        );
      });
    render([first, second, other]);
    expect(readOther).toHaveBeenCalled();
    readOther.mockClear();

    act(() => card(0).click());
    act(() => card(1).click());
    expect(onEventClick).toHaveBeenLastCalledWith(second, 1);
    expect(container.querySelectorAll('pre')).toHaveLength(2);
    expect(readOther).not.toHaveBeenCalled();

    const updated = { ...first, value: 'Updated label' };
    render([updated, second, other, event('appended')]);
    expect(card(0).querySelector('pre')?.textContent).toContain(
      'Updated label',
    );
    expect(card(1).querySelector('pre')).not.toBeNull();
    expect(card(3).querySelector('pre')).toBeNull();
    act(() => card(0).click());
    expect(onEventClick).toHaveBeenLastCalledWith(updated, 0);
    expect(card(0).querySelector('pre')).toBeNull();
    expect(card(1).querySelector('pre')).not.toBeNull();
  });

  it('keeps expanded details with their event across insertions and reordering', () => {
    const first = event('first');
    const second = event('second');
    const render = (events: RecordedEvent[]) =>
      act(() => root.render(<RecordTimeline events={events} />));
    render([first, second]);
    act(() => card(1).click());
    render([event('new'), first, second]);
    expect(card(1).querySelector('pre')).toBeNull();
    expect(card(2).querySelector('pre')?.textContent).toContain('second');
    render([second, first]);
    expect(card(0).querySelector('pre')?.textContent).toContain('second');
    render([event('replacement'), first]);
    expect(container.querySelector('pre')).toBeNull();
  });

  it('keeps screenshot and copy clicks separate from row toggles', async () => {
    const onEventClick = rs.fn();
    const writeText = rs.fn().mockResolvedValue(undefined);
    const item = {
      ...event('photo'),
      screenshotAfter: 'data:image/png;base64,AAAA',
      value: 'x'.repeat(50),
    };
    rs.stubGlobal(
      'navigator',
      Object.create(navigator, { clipboard: { value: { writeText } } }),
    );
    act(() =>
      root.render(
        <App>
          <RecordTimeline events={[item]} onEventClick={onEventClick} />
        </App>,
      ),
    );
    act(() =>
      card(0)
        .querySelector<HTMLElement>('.record-timeline-screenshot-thumbnail')!
        .click(),
    );
    expect(onEventClick).not.toHaveBeenCalled();
    act(() => card(0).click());
    expect(card(0).querySelector('pre')?.textContent).not.toContain(item.value);
    await act(async () =>
      card(0).querySelector<HTMLButtonElement>('[title="Copy JSON"]')!.click(),
    );
    expect(writeText).toHaveBeenCalledWith(JSON.stringify(item, null, 2));
    expect(card(0).querySelector('pre')).not.toBeNull();
    expect(onEventClick).toHaveBeenCalledTimes(1);
  });
});
