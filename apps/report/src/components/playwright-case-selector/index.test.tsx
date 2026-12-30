/** @rstest-environment jsdom */
import { ReportActionDump } from '@midscene/core';
import { expect, it, rs } from '@rstest/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { PlaywrightTasks } from '../../types';
import { PlaywrightCaseSelector } from './index';

rs.mock('../store', () => ({ useExecutionDump: () => undefined }));
rs.mock('@midscene/visualizer', () => ({
  iconForStatus: () => null,
  timeCostStrElement: () => null,
}));
rs.mock('./index.less', () => ({}));

it('keeps case rows stable while scrolling and tracks a moving selector', async () => {
  rs.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const dump = new ReportActionDump({
    executions: [],
    groupName: 'case',
    sdkVersion: 'test',
    modelBriefs: [],
  });
  const get = rs.fn(() => dump);
  const dumps: PlaywrightTasks[] = ['first', 'second'].map((id) => ({
    get,
    attributes: {
      playwright_test_id: id,
      playwright_test_title: id,
      playwright_test_description: '',
      playwright_test_duration: 0,
      playwright_test_status: 'passed',
    },
  }));
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<PlaywrightCaseSelector dumps={dumps} />),
    );
    const header = container.querySelector<HTMLElement>('.selector-header')!;
    const anchor = container.querySelector<HTMLElement>(
      '.modern-playwright-selector',
    )!;
    let bottom = 20;
    let left = 5;
    anchor.getBoundingClientRect = () => ({ bottom, left }) as DOMRect;
    const toggle = () => act(async () => header.click());
    const position = () => {
      const { top, left } =
        container.querySelector<HTMLElement>('.selector-content')!.style;
      return [top, left];
    };
    await toggle();
    expect(position()).toEqual(['30px', '5px']);
    get.mockClear();
    const list = container.querySelector('.options-list')!;
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        list.dispatchEvent(new Event('scroll'));
      });
    }
    expect(get).not.toHaveBeenCalled();
    await act(async () => {
      bottom = 40;
      window.dispatchEvent(new Event('scroll'));
      bottom = 20;
      window.dispatchEvent(new Event('scroll'));
    });
    expect(position()).toEqual(['30px', '5px']);
    await act(async () => {
      left = 15;
      window.dispatchEvent(new Event('scroll'));
    });
    expect(position()).toEqual(['30px', '15px']);
    await toggle();
    bottom = 70;
    await toggle();
    expect(position()).toEqual(['80px', '15px']);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    rs.unstubAllGlobals();
  }
});
