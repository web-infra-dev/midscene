import { afterAll, beforeAll, describe, expect, it, rs } from '@rstest/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const docs = rs.hoisted(() => ({ lang: 'en' }));
rs.mock('@rspress/core/runtime', () => ({
  useLang: () => docs.lang,
}));

import {
  GroundingBenchmarkPreview,
  GroundingBenchmarkReportLink,
} from '../theme/components/GroundingBenchmarkPreview';

describe('Grounding benchmark links', () => {
  const brief = 'https://example.com/brief.html';
  const report = 'https://example.com/report.html?v=1';

  beforeAll(() => {
    rs.stubGlobal('__MIDSCENE_GROUNDING_BRIEF_URL__', brief);
    rs.stubGlobal('__MIDSCENE_GROUNDING_REPORT_URL__', `${report}#/overview`);
  });

  afterAll(() => {
    rs.unstubAllGlobals();
  });

  it.each(['en', 'zh'])(
    'uses the %s docs language for every report URL',
    (lang) => {
      docs.lang = lang;
      const preview = createElement(GroundingBenchmarkPreview, {
        title: 'Preview',
      });
      const renderLink = (testcaseId?: string) => {
        const props = { children: 'Report', testcaseId };
        return renderToStaticMarkup(
          createElement(GroundingBenchmarkReportLink, props),
        );
      };

      expect(renderToStaticMarkup(preview)).toContain(
        `src="${brief}?lang=${lang}"`,
      );
      expect(renderLink()).toContain(
        `href="${report}&amp;lang=${lang}#/overview"`,
      );
      expect(renderLink('case/1')).toContain(
        `href="${report}&amp;lang=${lang}#/testcases/case%2F1"`,
      );
    },
  );
});
