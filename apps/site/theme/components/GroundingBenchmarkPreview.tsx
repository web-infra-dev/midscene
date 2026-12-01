import type { ReactNode } from 'react';

export function GroundingBenchmarkReportLink({
  children,
  testcaseId,
}: { children: ReactNode; testcaseId?: string }) {
  const href = testcaseId
    ? `${__MIDSCENE_GROUNDING_REPORT_URL__.split('#', 1)[0]}#/testcases/${encodeURIComponent(testcaseId)}`
    : __MIDSCENE_GROUNDING_REPORT_URL__;
  return (
    <a className="rp-link" href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

export function GroundingBenchmarkPreview({ title }: { title: string }) {
  if (!__MIDSCENE_GROUNDING_BRIEF_URL__) return null;

  return (
    <iframe
      src={__MIDSCENE_GROUNDING_BRIEF_URL__}
      title={title}
      loading="lazy"
      style={{
        display: 'block',
        width: 'calc(100% - 15px)',
        height: 'calc(clamp(600px, 80vh, 760px) - 65px)',
        border: '1px solid var(--rp-c-divider, #d8dee8)',
        borderRadius: 8,
      }}
    />
  );
}
