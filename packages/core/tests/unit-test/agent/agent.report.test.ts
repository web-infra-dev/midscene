import fs from 'node:fs';
import path from 'node:path';
import type { AbstractInterface } from '@/device';

import { Agent as PageAgent } from '@/agent';
import type { ReportActionDump } from '@/index';
import {
  getVersion,
  reportHTMLContent,
  sleep,
  stringifyDumpData,
  writeLogFile,
} from '@/utils';
import { mockPage, mockedModelConfig } from './agent-fixture';

import { beforeEach, describe, expect, it, rs } from '@rstest/core';

declare const __VERSION__: string;
// Mock only the necessary parts to avoid side effects
rs.mock('@/utils', { spy: true });

rs.mocked(writeLogFile).mockReturnValue('');
rs.mocked(reportHTMLContent).mockReturnValue('');
rs.mocked(stringifyDumpData).mockReturnValue('{}');
rs.mocked(getVersion).mockReturnValue(__VERSION__);
rs.mocked(sleep).mockResolvedValue(undefined);

rs.mock('@midscene/shared/logger', () => ({
  getDebug: rs.fn(() => rs.fn()),
  logMsg: rs.fn(),
}));

describe('PageAgent logContent', () => {
  let agent: PageAgent;

  beforeEach(() => {
    agent = new PageAgent(mockPage, {
      modelConfig: mockedModelConfig,
    });
    const dumpPath = path.join(__dirname, '../fixtures', 'dump.json');
    agent.dump = JSON.parse(
      fs.readFileSync(dumpPath, 'utf-8'),
    ) as unknown as ReportActionDump;
  });

  it('should return correct content', async () => {
    expect(agent.dump.executions[0].tasks[0].uiContext).toBeDefined();
    expect(agent.dump.executions[0].tasks[0].log).toBeDefined();
    const content = agent._unstableLogContent() as ReportActionDump;
    expect(content).matchSnapshot();
    // _unstableLogContent() now returns all fields including uiContext and log
    // These are no longer stripped out as the method behavior has changed
    expect(content.executions[0].tasks[0].uiContext).toBeDefined();
    expect(content.executions[0].tasks[0].log).toBeDefined();
    expect(agent.dump.executions[0].tasks[0].uiContext).toBeDefined();
    expect(agent.dump.executions[0].tasks[0].log).toBeDefined();
  });
});

describe('PageAgent reportFileName', () => {
  beforeEach(() => {
    rs.clearAllMocks();
  });

  it('should use external reportFileName when provided', () => {
    const customReportName = 'my-custom-report-name';
    const agent = new PageAgent(mockPage, {
      reportFileName: customReportName,
      modelConfig: mockedModelConfig,
    });

    expect(agent.reportFileName).toBe(customReportName);
  });

  it('should reject empty reportFileName when provided', () => {
    expect(
      () =>
        new PageAgent(mockPage, {
          reportFileName: '',
          modelConfig: mockedModelConfig,
        }),
    ).toThrow('reportFileName must be a non-empty string');
  });

  it('should generate reportFileName when not provided', () => {
    const agent = new PageAgent(mockPage, {
      modelConfig: mockedModelConfig,
    });

    // The generated name should contain puppeteer and follow the pattern
    // Note: uuid() generates base-36 strings (0-9, a-z)
    expect(agent.reportFileName).toMatch(
      /puppeteer-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}-[a-z0-9]{8}/,
    );
  });

  it('should use testId for generated reportFileName when provided', () => {
    const agent = new PageAgent(mockPage, {
      testId: 'test-123',
      modelConfig: mockedModelConfig,
    });

    // The generated name should contain test-123 and follow the pattern
    // Note: uuid() generates base-36 strings (0-9, a-z)
    expect(agent.reportFileName).toMatch(
      /test-123-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}-[a-z0-9]{8}/,
    );
  });

  it('should prioritize external reportFileName over testId', () => {
    const customReportName = 'my-custom-report';
    const agent = new PageAgent(mockPage, {
      reportFileName: customReportName,
      testId: 'test-456',
      modelConfig: mockedModelConfig,
    });

    expect(agent.reportFileName).toBe(customReportName);
  });

  it('should fallback to "web" when interfaceType is not available', () => {
    const mockPageWithoutType = {
      ...mockPage,
      interfaceType: undefined,
    } as unknown as AbstractInterface;

    const agent = new PageAgent(mockPageWithoutType, {
      modelConfig: mockedModelConfig,
    });

    // The generated name should contain web and follow the pattern
    // Note: uuid() generates base-36 strings (0-9, a-z)
    expect(agent.reportFileName).toMatch(
      /web-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}-[a-z0-9]{8}/,
    );
  });

  it('should pass persistExecutionDump option to the report generator', () => {
    const agent = new PageAgent(mockPage, {
      persistExecutionDump: false,
      modelConfig: mockedModelConfig,
    });

    expect((agent as any).opts.persistExecutionDump).toBe(false);
  });
});
