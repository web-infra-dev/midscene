import { type ReactNode, createContext, useContext } from 'react';
import reportLogoDark from './assets/test-report-logo-dark.png';
import reportLogoLight from './assets/test-report-logo-light.png';
import { StudioIcon } from './studio-primitives';

export const ReportThemeContext = createContext({
  darkModeEnabled: false,
  setDarkModeEnabled: (_value: boolean) => {},
});

export function ReportHeader({
  children,
  right,
  onBack,
  breadcrumbs,
}: {
  children?: ReactNode;
  right?: ReactNode;
  onBack?(): void;
  breadcrumbs?: ReactNode;
}) {
  const { darkModeEnabled, setDarkModeEnabled } =
    useContext(ReportThemeContext);
  return (
    <header className="runner-studio-header">
      <div className="runner-studio-brand">
        <a
          href="https://www.midscenejs.com/"
          target="_blank"
          rel="noreferrer"
          aria-label="Midscene.js"
        >
          <span className="runner-studio-mark">
            <img
              src={darkModeEnabled ? reportLogoDark : reportLogoLight}
              alt=""
            />
          </span>
          <b>Midscene.js</b>
        </a>
        {onBack ? (
          <>
            <span className="runner-studio-slash">/</span>
            <button
              type="button"
              className="runner-back-button"
              onClick={onBack}
            >
              Overview
            </button>
          </>
        ) : !breadcrumbs ? (
          <>
            <span className="runner-studio-slash">/</span>
            <span>Overview</span>
          </>
        ) : null}
        {breadcrumbs}
      </div>
      {children}
      <div className="runner-studio-header-right">
        {right}
        <button
          type="button"
          className="runner-theme-toggle"
          onClick={() => setDarkModeEnabled(!darkModeEnabled)}
          aria-label="Toggle theme"
        >
          <StudioIcon name={darkModeEnabled ? 'moon' : 'sun'} />
        </button>
      </div>
    </header>
  );
}
