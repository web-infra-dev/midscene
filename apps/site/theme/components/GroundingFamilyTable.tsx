import { families as presetFamilies } from '../../../../packages/cli/src/benchmark-grounding/presets/metadata.json';
import {
  GroundingMetricBadge,
  GroundingTableLabel,
} from './GroundingMetricBadge';

type MetricColumns<T> = [accuracy: T, performance: T, economy: T, balance: T];
type ModelMetric = [model: string, value: string];
type FamilyRow = { name: keyof typeof presetFamilies } & (
  | { winners: MetricColumns<ModelMetric> }
  | { onlyModel: string; values: MetricColumns<string> }
);

// Values follow the Model Performance Breakdown in report 1795427046466.
const families: FamilyRow[] = [
  {
    name: 'Gemini',
    winners: [
      ['gemini-4-hydrogen', '99.0%'],
      ['gemini-3.5-flash', '1.16 s'],
      ['gemini-3.8-flash', '723 cases / $1'],
      ['gemini-3.8-flash', '29.6'],
    ],
  },
  {
    name: 'GPT',
    winners: [
      ['gpt-6.2-sol', '98.0%'],
      ['gpt-5.6-luna', '0.59 s'],
      ['gpt-6-luna', '1,683 cases / $1'],
      ['gpt-6-luna', '39.8'],
    ],
  },
  {
    name: 'Qwen',
    winners: [
      ['qwen3.8-max', '90.0%'],
      ['qwen3.8-flash', '2.18 s'],
      ['qwen3.8-flash', '1,387 cases / $1'],
      ['qwen3.7-plus', '15.4'],
    ],
  },
  {
    name: 'Hunyuan',
    winners: [
      ['hy4', '82.5%'],
      ['hy4-flash', '2.29 s'],
      ['hy4-flash', '10,835 cases / $1'],
      ['hy4-flash', '22.5'],
    ],
  },
  {
    name: 'Kimi',
    winners: [
      ['kimi-k3', '81.0%'],
      ['kimi-k3', '0.38 s'],
      ['kimi-k3', '797 cases / $1'],
      ['kimi-k3', '33.3'],
    ],
  },
  {
    name: 'Doubao',
    winners: [
      ['seed-evolving', '78.5%'],
      ['seed-2.0-mini', '1.30 s'],
      ['seed-2.0-mini', '4,366 cases / $1'],
      ['seed-2.1-lite', '22.7'],
    ],
  },
  {
    name: 'StepFun',
    onlyModel: 'step-3.7-flash',
    values: ['77.0%', '4.87 s', '1,108 cases / $1', '11.7'],
  },
  {
    name: 'MiMo',
    onlyModel: 'mimo-v2.6-flash',
    values: ['73.0%', '0.67 s', '2,263 cases / $1', '25.8'],
  },
  {
    name: 'DeepSeek',
    onlyModel: 'deepseek-v4.1-flash',
    values: ['68.5%', '0.20 s', '16,093 cases / $1', '38.9'],
  },
  {
    name: 'Jev',
    onlyModel: 'jev-1.14',
    values: ['59.0%', '0.08 s', '6,704 cases / $1', '29.0'],
  },
];

const familyLabels = { zh: '模型家族', en: 'Model family' } as const;
const metrics = [
  { label: 'Accuracy', badge: 'accuracy' },
  { label: 'Performance', badge: 'performance' },
  { label: 'Economy', badge: 'economy' },
  { label: 'Balance', badge: 'balance' },
] as const;

type Locale = keyof typeof familyLabels;

export function GroundingFamilyTable({ locale }: { locale: Locale }) {
  return (
    <div className="rp-table-scroll-container rp-scrollbar">
      <table className="grounding-family-table">
        <thead>
          <tr>
            <th scope="col">{familyLabels[locale]}</th>
            {metrics.map(({ label, badge }) => (
              <th key={label} scope="col">
                <GroundingMetricBadge metric={badge}>
                  {label}
                </GroundingMetricBadge>
                {'\u00a0'}
                <sup lang="en">top1</sup>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {families.map((family) => {
            const style = presetFamilies[family.name];
            const logo = 'logo' in style ? style.logo : undefined;
            const winners =
              'winners' in family
                ? family.winners
                : family.values.map((value) => [family.onlyModel, value]);
            return (
              <tr key={family.name}>
                <td>
                  <strong>
                    <GroundingTableLabel icon={logo}>
                      {family.name}
                    </GroundingTableLabel>
                  </strong>
                </td>
                {winners.map(([model, value], column) => (
                  <td key={metrics[column].label}>
                    <code>{model}</code>
                    <br />
                    <small>{value}</small>
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
