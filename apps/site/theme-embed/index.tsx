import Models from '../docs/zh/common/model-api-setup-models.mdx';
import { getEmbedMdxComponents } from '../theme/components/ModelConfigBrowser';

export * from '../theme/index';

/**
 * Standalone embed layout: renders the model selector directly regardless of URL pathname,
 * so the built single HTML file works from any CDN path or file:// URL without 404ing.
 */
export function Layout() {
  return <Models embed components={getEmbedMdxComponents()} />;
}
