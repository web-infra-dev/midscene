import { Link } from '@rspress/core/theme-original';
import { ArrowRight } from 'lucide-react';
import { useI18n, useI18nUrl } from '../i18n';
import './AgentInstructions.css';

interface InstructionMethod {
  name: string;
  anchor: string;
}

interface InstructionRow {
  title: string;
  description: string;
  methods: InstructionMethod[];
}

export function AgentInstructions() {
  const t = useI18n();
  const tUrl = useI18nUrl();

  const rows: InstructionRow[] = [
    {
      title: t('instructionPlanTitle'),
      description: t('instructionPlanDesc'),
      methods: [{ name: 'aiAct', anchor: '#agentaiact' }],
    },
    {
      title: t('instructionInstantTitle'),
      description: t('instructionInstantDesc'),
      methods: [
        { name: 'aiTap', anchor: '#agentaitap' },
        { name: 'aiInput', anchor: '#agentaiinput' },
        { name: 'aiScroll', anchor: '#agentaiscroll' },
      ],
    },
    {
      title: t('instructionInsightTitle'),
      description: t('instructionInsightDesc'),
      methods: [
        { name: 'aiAssert', anchor: '#agentaiassert' },
        { name: 'aiQuery', anchor: '#agentaiquery' },
        { name: 'aiBoolean', anchor: '#agentaiboolean' },
      ],
    },
  ];

  return (
    <div className="agent-instructions">
      <ul className="agent-instructions__list">
        {rows.map(({ title, description, methods }) => (
          <li key={title} className="agent-instructions__row">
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
            <div className="agent-instructions__summary">
              <strong>{title}</strong>
              <span>{description}</span>
            </div>
          </li>
        ))}
      </ul>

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
