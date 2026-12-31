import { useLang } from '@rspress/core/runtime';
import React, { type ReactNode } from 'react';

function useReportUrl(href: string, testcaseId?: string) {
  const lang = useLang();
  if (!href) return href;

  const url = new URL(href, globalThis.location?.href);
  url.searchParams.set('lang', lang);
  if (testcaseId) url.hash = `/testcases/${encodeURIComponent(testcaseId)}`;
  return url.href;
}

export function GroundingBenchmarkReportLink({
  children,
  testcaseId,
}: { children: ReactNode; testcaseId?: string }) {
  const href = useReportUrl(__MIDSCENE_GROUNDING_REPORT_URL__, testcaseId);
  return (
    <a className="rp-link" href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

export function GroundingBenchmarkPreview({ title }: { title: string }) {
  const src = useReportUrl(__MIDSCENE_GROUNDING_BRIEF_URL__);
  if (!src) return null;

  return (
    <iframe
      src={src}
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
