import { Page } from '@/puppeteer/base-page';
import { expect, it, rs } from '@rstest/core';

it.each([
  "//div[@class='outer']/span[text()='value']",
  '//div[@class="outer"]/span[text()="value"]',
  `//div[@class='outer']/span[@title="inner's content"]`,
])(
  'passes the original XPath to the element inspector for %s',
  async (xpath) => {
    const page = new Page({} as any, 'puppeteer');
    const rect = { left: 10, top: 20, width: 100, height: 40 };
    const evaluate = rs
      .spyOn(page, 'evaluateJavaScript')
      .mockResolvedValue({ rect });
    await expect(
      page.rectMatchesCacheFeature({ xpaths: [xpath] }),
    ).resolves.toEqual(rect);
    const script = evaluate.mock.calls[0][0];
    const prefix = 'midscene_element_inspector.getElementInfoByXpath(';
    expect(script).toContain(prefix);
    const serialized = script.slice(
      script.lastIndexOf(prefix) + prefix.length,
      -1,
    );
    expect(JSON.parse(serialized)).toBe(xpath);
  },
);
