import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { StudioIcon } from './studio-primitives';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const COPY_FEEDBACK_MS = 2000;

export function isTextOverflowing(
  metrics: Pick<HTMLElement, 'scrollWidth' | 'clientWidth'>,
  text?: string,
): boolean {
  if (text !== undefined && /[\r\n]/.test(text)) return true;
  return (
    metrics.clientWidth > 0 && metrics.scrollWidth - metrics.clientWidth > 1
  );
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall back to execCommand when Clipboard API is unavailable (e.g. file://).
    }
  }
  if (
    typeof document === 'undefined' ||
    typeof document.execCommand !== 'function' ||
    !document.body
  ) {
    return false;
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.top = '-9999px';
  textarea.style.left = '-9999px';
  const activeElement =
    typeof (document.activeElement as HTMLElement | null)?.focus === 'function'
      ? (document.activeElement as HTMLElement)
      : null;
  document.body.appendChild(textarea);
  textarea.select();
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  } finally {
    document.body.removeChild(textarea);
    activeElement?.focus({ preventScroll: true });
  }
  return copied;
}

export function CaseTitleBar({
  name,
  defaultExpanded = false,
  defaultExpandable = false,
}: {
  name: string;
  defaultExpanded?: boolean;
  defaultExpandable?: boolean;
}): JSX.Element {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [canExpand, setCanExpand] = useState(defaultExpandable);
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>(
    'idle',
  );
  const textRef = useRef<HTMLParagraphElement>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout>>();
  const textId = useId();

  useEffect(() => {
    setExpanded(defaultExpanded);
    setCopyStatus('idle');
    clearTimeout(copyTimerRef.current);
  }, [name, defaultExpanded]);

  useEffect(() => () => clearTimeout(copyTimerRef.current), []);

  useIsomorphicLayoutEffect(() => {
    if (expanded) return;
    const textEl = textRef.current;
    if (!textEl) return;

    const measure = () => {
      setCanExpand(isTextOverflowing(textEl, name));
    };

    measure();

    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(measure)
        : undefined;
    observer?.observe(textEl);
    if (textEl.parentElement) observer?.observe(textEl.parentElement);

    window.addEventListener('resize', measure);
    let cancelled = false;
    document.fonts?.ready
      ?.then(() => {
        if (!cancelled) measure();
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [name, expanded]);

  const handleCopy = async () => {
    clearTimeout(copyTimerRef.current);
    const ok = await copyTextToClipboard(name);
    setCopyStatus(ok ? 'copied' : 'failed');
    copyTimerRef.current = setTimeout(() => {
      setCopyStatus('idle');
    }, COPY_FEEDBACK_MS);
  };

  const showExpandToggle = expanded || canExpand;
  const copyLabel =
    copyStatus === 'copied'
      ? 'Copied case name'
      : copyStatus === 'failed'
        ? 'Copy case name failed'
        : 'Copy case name';

  return (
    <div
      className={`runner-case-title-bar${expanded ? ' is-expanded' : ''}`}
      data-expanded={expanded ? 'true' : 'false'}
    >
      <span className="runner-case-title-badge">Case</span>
      <p
        id={textId}
        ref={textRef}
        className="runner-case-title-text"
        title={!expanded && canExpand ? name : undefined}
      >
        {name}
      </p>
      <div className="runner-case-title-actions">
        {showExpandToggle ? (
          <button
            type="button"
            className="runner-case-title-action"
            aria-expanded={expanded}
            aria-controls={textId}
            onClick={() => setExpanded((value) => !value)}
          >
            <span>{expanded ? 'Collapse' : 'Expand'}</span>
            <StudioIcon name={expanded ? 'up' : 'down'} />
          </button>
        ) : null}
        <button
          type="button"
          className={`runner-case-title-action${copyStatus === 'copied' ? ' is-copied' : copyStatus === 'failed' ? ' is-failed' : ''}`}
          aria-label={copyLabel}
          title={copyLabel}
          onClick={() => void handleCopy()}
        >
          <StudioIcon name={copyStatus === 'copied' ? 'check' : 'copy'} />
          <span>
            {copyStatus === 'copied'
              ? 'Copied'
              : copyStatus === 'failed'
                ? 'Failed'
                : 'Copy'}
          </span>
        </button>
      </div>
    </div>
  );
}
