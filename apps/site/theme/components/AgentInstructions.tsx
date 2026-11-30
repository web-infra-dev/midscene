import { Link } from '@rspress/core/theme-original';
import { ArrowRight, Compass, Eye, MousePointerClick } from 'lucide-react';
import { useI18n, useI18nUrl } from '../i18n';
import './AgentInstructions.css';

interface InstructionMethod {
  name: string;
  anchor: string;
}

interface InstructionCard {
  index: string;
  icon: typeof Compass;
  title: string;
  description: string;
  methods: InstructionMethod[];
  exampleMethod: string;
  examplePrompt: string;
}

export function AgentInstructions() {
  const t = useI18n();
  const tUrl = useI18nUrl();

  const items: InstructionCard[] = [
    {
      index: '01',
      icon: Compass,
      title: t('instructionPlanTitle'),
      description: t('instructionPlanDesc'),
      methods: [{ name: 'aiAct', anchor: '#agentaiact' }],
      exampleMethod: 'aiAct',
      examplePrompt: t('instructionPlanExample'),
    },
    {
      index: '02',
      icon: MousePointerClick,
      title: t('instructionInstantTitle'),
      description: t('instructionInstantDesc'),
      methods: [
        { name: 'aiTap', anchor: '#agentaitap' },
        { name: 'aiInput', anchor: '#agentaiinput' },
        { name: 'aiScroll', anchor: '#agentaiscroll' },
      ],
      exampleMethod: 'aiTap',
      examplePrompt: t('instructionInstantExample'),
    },
    {
      index: '03',
      icon: Eye,
      title: t('instructionInsightTitle'),
      description: t('instructionInsightDesc'),
      methods: [
        { name: 'aiAssert', anchor: '#agentaiassert' },
        { name: 'aiQuery', anchor: '#agentaiquery' },
        { name: 'aiBoolean', anchor: '#agentaiboolean' },
      ],
      exampleMethod: 'aiAssert',
      examplePrompt: t('instructionInsightExample'),
    },
  ];

  return (
    <div className="agent-instructions">
      <div className="agent-instructions__grid">
        {items.map(
          ({
            index,
            icon: Icon,
            title,
            description,
            methods,
            exampleMethod,
            examplePrompt,
          }) => (
            <div key={index} className="agent-instructions__card">
              <div className="agent-instructions__top">
                <span className="agent-instructions__icon" aria-hidden="true">
                  <Icon size={16} strokeWidth={1.6} />
                </span>
                <span className="agent-instructions__index" aria-hidden="true">
                  {index}
                </span>
              </div>

              <div className="agent-instructions__body">
                <strong>{title}</strong>
                <p>{description}</p>
              </div>

              <div className="agent-instructions__methods">
                {methods.map((method) => (
                  <Link
                    key={method.name}
                    className="agent-instructions__pill"
                    href={tUrl(`/reference/${method.anchor}`)}
                  >
                    {method.name}
                  </Link>
                ))}
              </div>

              <div className="agent-instructions__example">
                <code>
                  <span className="agent-instructions__fn">
                    {exampleMethod}
                  </span>
                  <span>(</span>
                  <span className="agent-instructions__str">
                    &apos;{examplePrompt}&apos;
                  </span>
                  <span>)</span>
                </code>
              </div>
            </div>
          ),
        )}
      </div>

      <div className="agent-instructions__footer">
        <span className="agent-instructions__note">
          {t('instructionMoreNote')}
        </span>
        <Link className="agent-instructions__link" href={tUrl('/reference/')}>
          <span>{t('instructionApiLink')}</span>
          <ArrowRight size={14} strokeWidth={1.6} aria-hidden="true" />
        </Link>
      </div>
    </div>
  );
}
