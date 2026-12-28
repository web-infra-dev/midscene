import type { TestRunReportDump } from '@midscene/core';
import { afterEach, describe, expect, it } from '@rstest/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTestReportFixture } from '../../../e2e/fixtures/test-report.mjs';
import {
  CaseTitleBar,
  copyTextToClipboard,
  isTextOverflowing,
} from './case-title-bar';
import { CaseWorkspaceHeader } from './case-workspace-header';
import { flattenRunnerCases } from './model';

const originalNavigator = Object.getOwnPropertyDescriptor(
  globalThis,
  'navigator',
);
const originalDocument = Object.getOwnPropertyDescriptor(
  globalThis,
  'document',
);

const restoreGlobals = () => {
  if (originalNavigator) {
    Object.defineProperty(globalThis, 'navigator', originalNavigator);
  } else {
    Reflect.deleteProperty(globalThis, 'navigator');
  }
  if (originalDocument) {
    Object.defineProperty(globalThis, 'document', originalDocument);
  } else {
    Reflect.deleteProperty(globalThis, 'document');
  }
};

afterEach(() => {
  restoreGlobals();
});

const longCaseName =
  'Case A: 搜索与加购的多步 Agent 流程 —— 评测对象输出为手动上传且包含多个并行运行实例，验证超长用例名称在报告详情页与截图归档场景下结尾字段仍可完整读取';

const makeCaseItem = (name: string) => {
  const dump = createTestReportFixture({
    sources: [
      {
        reportId: 'agent',
        scopeId: 'attempt-2',
        executionIds: ['execution'],
        sourcePath: 'agent.html',
      },
    ],
    metrics: {
      modelCallCount: 0,
      modelTimeMs: 0,
      promptTokens: 0,
      cachedInputTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
    },
  }) as TestRunReportDump;
  const item = flattenRunnerCases(dump)[0];
  item.testCase.name = name;
  return item;
};

describe('isTextOverflowing', () => {
  it('detects horizontal overflow while ignoring subpixel 1px tolerance and unmeasured elements', () => {
    expect(isTextOverflowing({ scrollWidth: 200, clientWidth: 200 })).toBe(
      false,
    );
    expect(isTextOverflowing({ scrollWidth: 201, clientWidth: 200 })).toBe(
      false,
    );
    expect(isTextOverflowing({ scrollWidth: 202, clientWidth: 200 })).toBe(
      true,
    );
    expect(isTextOverflowing({ scrollWidth: 200, clientWidth: 0 })).toBe(false);
  });

  it('treats multiline case names as overflowing single-line headers', () => {
    expect(
      isTextOverflowing(
        { scrollWidth: 100, clientWidth: 200 },
        'Line 1\nLine 2',
      ),
    ).toBe(true);
    expect(
      isTextOverflowing({ scrollWidth: 0, clientWidth: 0 }, 'Line 1\r\nLine 2'),
    ).toBe(true);
    expect(
      isTextOverflowing({ scrollWidth: 100, clientWidth: 200 }, 'Single line'),
    ).toBe(false);
  });
});

describe('copyTextToClipboard', () => {
  it('uses navigator.clipboard.writeText when available', async () => {
    let copied = '';
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          writeText: async (text: string) => {
            copied = text;
          },
        },
      },
    });
    expect(await copyTextToClipboard(longCaseName)).toBe(true);
    expect(copied).toBe(longCaseName);
  });

  it('falls back to document.execCommand when Clipboard API rejects', async () => {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          writeText: async () => {
            throw new Error('NotAllowedError');
          },
        },
      },
    });
    const appended: unknown[] = [];
    const removed: unknown[] = [];
    let selected = false;
    let execCommandName = '';
    let restoredFocus = false;
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        activeElement: {
          focus: () => {
            restoredFocus = true;
          },
        },
        body: {
          appendChild: (node: unknown) => appended.push(node),
          removeChild: (node: unknown) => removed.push(node),
        },
        createElement: () => ({
          value: '',
          style: {},
          setAttribute: () => {},
          select: () => {
            selected = true;
          },
        }),
        execCommand: (command: string) => {
          execCommandName = command;
          return true;
        },
      },
    });

    expect(await copyTextToClipboard(longCaseName)).toBe(true);
    expect(selected).toBe(true);
    expect(execCommandName).toBe('copy');
    expect(restoredFocus).toBe(true);
    expect(appended).toHaveLength(1);
    expect(removed).toEqual(appended);
    expect((appended[0] as { value: string }).value).toBe(longCaseName);
  });

  it('returns false when no clipboard mechanism is available', async () => {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {},
    });
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: undefined,
    });
    expect(await copyTextToClipboard('short')).toBe(false);
  });
});

describe('CaseTitleBar', () => {
  it('renders the Case badge, full name, and Copy action without Expand when it fits on one line', () => {
    const html = renderToStaticMarkup(<CaseTitleBar name={longCaseName} />);
    expect(html).toContain('runner-case-title-bar');
    expect(html).toContain('data-expanded="false"');
    expect(html).toContain('>Case</span>');
    expect(html).toContain(longCaseName);
    expect(html).toContain('aria-label="Copy case name"');
    expect(html).toContain('>Copy</span>');
    expect(html).not.toContain('>Expand</span>');
    expect(html).not.toContain('aria-expanded=');
  });

  it('renders Expand with aria-expanded=false when collapsed and overflowing', () => {
    const html = renderToStaticMarkup(
      <CaseTitleBar name={longCaseName} defaultExpandable />,
    );
    expect(html).toContain('data-expanded="false"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-controls=');
    expect(html).toContain('>Expand</span>');
    expect(html).toContain(`title="${longCaseName}"`);
  });

  it('renders Collapse with aria-expanded=true and omits hover tooltip when expanded', () => {
    const html = renderToStaticMarkup(
      <CaseTitleBar name={longCaseName} defaultExpandable defaultExpanded />,
    );
    expect(html).toContain('runner-case-title-bar is-expanded');
    expect(html).toContain('data-expanded="true"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('>Collapse</span>');
    expect(html).not.toContain(`title="${longCaseName}"`);
  });
});

describe('CaseWorkspaceHeader case title presentation', () => {
  it('includes the full case name in the heading tooltip and omits the extra bar until overflow is measured', () => {
    const item = makeCaseItem(longCaseName);
    const html = renderToStaticMarkup(
      <CaseWorkspaceHeader
        item={item}
        backLabel="Overview"
        onBack={() => {}}
      />,
    );
    expect(html).toContain(`title="${longCaseName} · `);
    expect(html).not.toContain('runner-case-title-bar');
  });
});
