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
      ['gemini-helium', '1.10 s'],
      ['gemini-3.5-flash', '356 cases / $1'],
      ['gemini-helium', '54.3'],
    ],
  },
  {
    name: 'GPT',
    winners: [
      ['gpt-6.2-sol', '98.0%'],
      ['gpt-5.6-terra', '0.98 s'],
      ['gpt-6-luna', '1,683 cases / $1'],
      ['gpt-6-luna', '58.5'],
    ],
  },
  {
    name: 'Qwen',
    winners: [
      ['qwen3.8-max', '92.0%'],
      ['qwen4-35b', '0.88 s'],
      ['qwen4-35b', '3,512 cases / $1'],
      ['qwen4-35b', '46.4'],
    ],
  },
  {
    name: 'Meta',
    onlyModel: 'muse-ember-1.1',
    values: ['91.0%', '2.07 s', '3,099 cases / $1', '61.8'],
  },
  {
    name: 'Coze',
    onlyModel: 'coze-2.2-turbo',
    values: ['91.0%', '2.46 s', '1,021 cases / $1', '47.7'],
  },
  {
    name: 'Doubao',
    winners: [
      ['seed-evolving', '90.5%'],
      ['seed-2.0-mini', '1.07 s'],
      ['seed-2.0-lite', '5,035 cases / $1'],
      ['seed-evolving', '50.9'],
    ],
  },
  {
    name: 'Hunyuan',
    winners: [
      ['hy4', '82.0%'],
      ['hy4', '2.68 s'],
      ['hy4-flash', '3,948 cases / $1'],
      ['hy4-flash', '32.2'],
    ],
  },
  {
    name: 'Kimi',
    winners: [
      ['kimi-k3', '81.0%'],
      ['kimi-k3.1-pro', '2.51 s'],
      ['kimi-k3.1-pro', '84 cases / $1'],
      ['kimi-k3.1-pro', '14.0'],
    ],
  },
  {
    name: 'Ling',
    onlyModel: 'ling-3.2-flash',
    values: ['80.5%', '1.11 s', '1,775 cases / $1', '45.6'],
  },
  {
    name: 'StepFun',
    onlyModel: 'step-3.7-flash',
    values: ['77.5%', '4.80 s', '1,233 cases / $1', '9.7'],
  },
  {
    name: 'MiMo',
    winners: [
      ['mimo-v2.6-pro', '75.0%'],
      ['mimo-v2.6-pro', '2.91 s'],
      ['mimo-v2.6-flash', '1,566 cases / $1'],
      ['mimo-v2.6-pro', '21.8'],
    ],
  },
  {
    name: 'DeepSeek',
    onlyModel: 'deepseek-v4.1-flash',
    values: ['71.0%', '0.69 s', '4,145 cases / $1', '37.8'],
  },
  {
    name: 'Jev',
    onlyModel: 'jev-1.16',
    values: ['66.0%', '0.09 s', '6,704 cases / $1', '32.7'],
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
