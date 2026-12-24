import { type ReactNode, createElement } from 'react';
import { StudioIcon } from './studio-primitives';

export function StatusBadge({
  label,
  tone,
  icon,
  quiet = false,
  className,
}: {
  label: string;
  tone: 'success' | 'warning' | 'failed' | 'neutral';
  icon?: ReactNode;
  quiet?: boolean;
  className?: string;
}): JSX.Element {
  return createElement(
    'span',
    {
      className: `runner-status-pill runner-status-badge is-${tone}${className ? ` ${className}` : ''}`,
    },
    <StudioIcon
      className="runner-badge-symbol"
      name={tone === 'failed' ? 'close' : tone === 'success' ? 'check' : 'dash'}
    />,
    quiet ? null : icon,
    createElement('span', null, label.toLowerCase()),
  );
}
