import { type ComponentType, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import type { ReportChart } from '../core/overview';
import type { BriefData } from '../core/reporter';
import { useHelpPopoverPosition } from './components/MetricHelp';
import { type ScatterLinkProps, ScatterPlot } from './components/ScatterPlot';
import './base.css';
import './brief.css';

function GroundingBriefChart({
  scatter,
  firstTestcase,
  LinkComponent,
}: {
  scatter: ReportChart['scatter'];
  firstTestcase?: string;
  LinkComponent: ComponentType<ScatterLinkProps>;
}) {
  useHelpPopoverPosition();
  return (
    <main className="model-scatter-brief">
      <ScatterPlot
        scatter={scatter}
        firstTestcase={firstTestcase}
        LinkComponent={LinkComponent}
        brief
      />
    </main>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing benchmark root element');

try {
  const embedded = document.getElementById('benchmark-data');
  if (!embedded?.textContent)
    throw new Error('Missing embedded benchmark data');
  const data = JSON.parse(embedded.textContent) as BriefData;
  if (data.mode !== 'brief' || !data.scatter || !data.indexFilename)
    throw new Error('Invalid embedded benchmark data');
  const lang = new URLSearchParams(window.location.search).get('lang');
  const query = lang ? `?lang=${encodeURIComponent(lang)}` : '';
  const ReportLink = ({ href, ...props }: ScatterLinkProps) => (
    <a
      {...props}
      href={`./${data.indexFilename}${query}#${href}`}
      target="_blank"
      rel="noreferrer"
    />
  );
  document.title = `Midscene Grounding Benchmark - Evaluation ${data.evaluationId}`;
  createRoot(root).render(
    <StrictMode>
      <GroundingBriefChart
        scatter={data.scatter}
        firstTestcase={data.firstTestcase}
        LinkComponent={ReportLink}
      />
    </StrictMode>,
  );
} catch (error) {
  root.setAttribute('role', 'alert');
  root.className = 'app-error';
  root.textContent = `Unable to open benchmark: ${error instanceof Error ? error.message : String(error)}`;
}
