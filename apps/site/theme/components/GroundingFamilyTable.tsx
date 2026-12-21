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
      ['gemini-helium', '99.5%'],
      ['gemini-3.5-flash', '1.16 s'],
      ['gemini-3.8-flash', '723 cases / $1'],
      ['gemini-helium', '28.0'],
    ],
  },
  {
    name: 'GPT',
    winners: [
      ['gpt-6.2-sol', '98.0%'],
      ['gpt-5.6-luna', '0.59 s'],
      ['gpt-6-luna', '1,683 cases / $1'],
      ['gpt-6-luna', '35.5'],
    ],
  },
  {
    name: 'Coze',
    onlyModel: 'coze-2.2-turbo',
    values: ['91.0%', '2.46 s', '1,020 cases / $1', '21.6'],
  },
  {
    name: 'Doubao',
    winners: [
      ['seed-evolving', '90.5%'],
      ['seed-2.0-mini', '0.93 s'],
      ['seed-2.0-mini', '14,146 cases / $1'],
      ['seed-2.0-mini', '26.4'],
    ],
  },
  {
    name: 'Qwen',
    winners: [
      ['qwen3.8-max', '90.0%'],
      ['qwen4-35b', '0.64 s'],
      ['qwen4-35b', '3,663 cases / $1'],
      ['qwen4-35b', '29.1'],
    ],
  },
  {
    name: 'Hunyuan',
    winners: [
      ['hy4', '82.5%'],
      ['hy4-flash', '2.29 s'],
      ['hy4-flash', '10,835 cases / $1'],
      ['hy4-flash', '18.1'],
    ],
  },
  {
    name: 'Kimi',
    winners: [
      ['kimi-k3', '81.0%'],
      ['kimi-k3', '0.38 s'],
      ['kimi-k3', '797 cases / $1'],
      ['kimi-k3', '30.5'],
    ],
  },
  {
    name: 'Ling',
    onlyModel: 'ling-3.2-flash',
    values: ['80.5%', '1.58 s', '1,775 cases / $1', '21.1'],
  },
  {
    name: 'StepFun',
    onlyModel: 'step-3.7-flash',
    values: ['77.0%', '4.87 s', '1,108 cases / $1', '8.0'],
  },
  {
    name: 'MiMo',
    onlyModel: 'mimo-v2.6-flash',
    values: ['73.0%', '0.67 s', '2,263 cases / $1', '22.8'],
  },
  {
    name: 'DeepSeek',
    onlyModel: 'deepseek-v4.1-flash',
    values: ['71.0%', '0.29 s', '27,183 cases / $1', '38.0'],
  },
  {
    name: 'Jev',
    onlyModel: 'jev-1.14',
    values: ['57.5%', '0.08 s', '6,704 cases / $1', '27.0'],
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
