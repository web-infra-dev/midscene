import { useLocation } from '@rspress/core/runtime';
import { Sidebar as OriginalSidebar } from '@rspress/core/theme-original';
import { isGetStartedPathPage } from './get-started-plan';
import { isModelApiSetupPathPage } from './model-manifest';
import './Sidebar.css';

// Rspress highlights a sidebar item only when its link equals the current
// route, so "Get started" (`/get-started`) and "Use a model API key"
// (`/model-api-setup`) are not highlighted on path pages under them.
export function Sidebar() {
  const { pathname } = useLocation();
  if (isGetStartedPathPage(pathname)) {
    return (
      <div className="midscene-sidebar-get-started-path">
        <OriginalSidebar />
      </div>
    );
  }
  if (isModelApiSetupPathPage(pathname)) {
    return (
      <div className="midscene-sidebar-model-api-setup-path">
        <OriginalSidebar />
      </div>
    );
  }
  return <OriginalSidebar />;
}
