import { CodeBlockRuntime } from '@rspress/core/theme';
import { useState } from 'react';
import { useI18n } from '../i18n';
import { SectionDivider } from './SectionDivider';
import './TestExample.css';

type ExampleTab = 'yaml' | 'rstest' | 'vitest';

export function TestExample({
  hideHeading = false,
}: { hideHeading?: boolean }) {
  const t = useI18n();
  const [activeTab, setActiveTab] = useState<ExampleTab>('yaml');
  const name = JSON.stringify(t('exampleCase'));
  const act = JSON.stringify(t('exampleAct'));
  const wait = JSON.stringify(t('exampleWait'));
  const assert = JSON.stringify(t('exampleAssert'));
  const yaml = `beforeEach:
  - gotoUrl: https://your-shop.example

cases:
  - name: ${name}
    steps:
      - aiAct: ${act}
      - aiWaitFor: ${wait}
      - aiAssert: ${assert}`;
  const javascript = (
    runner: 'rstest' | 'vitest',
  ) => `import { test } from '${runner === 'rstest' ? '@rstest/core' : 'vitest'}';
import { PlaywrightAgent } from '@midscene/web/playwright';

// ${t('exampleSetupOmitted')}
test(${name}, async () => {
  const agent = new PlaywrightAgent(page);
  await agent.aiAct(${act});
  await agent.aiWaitFor(${wait});
  await agent.aiAssert(${assert});
}, 180_000);`;

  const tabs: Array<{
    value: ExampleTab;
    label: string;
    lang: string;
    code: string;
  }> = [
    {
      value: 'yaml',
      label: 'YAML · @midscene/test',
      lang: 'yaml',
      code: yaml,
    },
    {
      value: 'rstest',
      label: 'Rstest + JavaScript',
      lang: 'javascript',
      code: javascript('rstest'),
    },
    {
      value: 'vitest',
      label: 'Vitest + JavaScript',
      lang: 'javascript',
      code: javascript('vitest'),
    },
  ];

  const current = tabs.find((tab) => tab.value === activeTab) ?? tabs[0];

  return (
    <>
      <section
        className="home-feature home-example"
        aria-labelledby={hideHeading ? undefined : 'home-example-title'}
      >
        <div className="home-feature__inner">
          {!hideHeading && (
            <header className="home-feature__header">
              <div className="home-feature__heading-block">
                <span className="home-feature__eyebrow">
                  <span aria-hidden="true">{'//'}</span>
                  {t('exampleEyebrow')}
                </span>
                <h2 id="home-example-title">{t('exampleHeading')}</h2>
              </div>
              <p className="home-chapter-intro">{t('exampleDesc')}</p>
            </header>
          )}

          <div className="home-example__code">
            <div className="home-example__bar" role="tablist">
              <span className="home-example__dots" aria-hidden="true">
                <span />
                <span />
                <span />
              </span>
              <div className="home-example__tabs">
                {tabs.map((tab) => {
                  const selected = tab.value === activeTab;
                  return (
                    <button
                      key={tab.value}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      className="home-example__tab"
                      data-active={selected || undefined}
                      onClick={() => setActiveTab(tab.value)}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="home-example__panel" role="tabpanel">
              <CodeBlockRuntime
                key={current.value}
                lang={current.lang}
                code={current.code}
                wrapCode
              />
            </div>
          </div>
        </div>
      </section>
      <SectionDivider className="home-feature__divider" />
    </>
  );
}
