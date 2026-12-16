import path from 'node:path';
import { defineConfig } from '@rslib/core';
import { syncCoreReportTemplateModules } from '../../scripts/report-template-utils.mjs';
import { syncCoreRoadbookTemplateModules } from '../../scripts/roadbook-template-utils.mjs';
import { createTypeCheckPlugin } from '../../scripts/rsbuild-utils.ts';
import { version } from './package.json';

const writeExistingViewerTemplates = () => ({
  name: 'write-existing-viewer-templates',
  setup: (api: { onAfterBuild: (fn: () => void) => void }) => {
    api.onAfterBuild(() => {
      for (const [name, sync] of [
        ['report', syncCoreReportTemplateModules],
        ['roadbook', syncCoreRoadbookTemplateModules],
      ] as const) {
        try {
          const writtenFiles = sync();
          console.log(
            `[@midscene/core] Existing ${name} template written to ${writtenFiles.length} module(s).`,
          );
        } catch (error) {
          console.warn(
            `[@midscene/core] Existing ${name} template is unavailable or invalid; keeping the placeholder template. ${error}`,
          );
        }
      }
    });
  },
});

export default defineConfig({
  lib: [
    {
      output: {
        distPath: {
          root: 'dist/lib',
        },
      },
      format: 'cjs',
      syntax: 'es2020',
      bundle: false,
    },
    {
      output: {
        distPath: {
          root: 'dist/es',
        },
      },
      dts: {
        bundle: false,
        distPath: 'dist/types',
      },
      format: 'esm',
      bundle: false,
      syntax: 'es2020',
    },
  ],
  source: {
    tsconfigPath: 'tsconfig.build.json',
    define: {
      __VERSION__: JSON.stringify(version),
      __DEV_REPORT_PATH__: JSON.stringify(
        process.env.USE_DEV_REPORT
          ? path.resolve(__dirname, '../../apps/report/dist/index.html')
          : '',
      ),
    },
  },
  output: {
    externals: [
      '#proxy-deps',
      '#yaml-execution-context',
      'undici',
      'fetch-socks',
    ],
    sourceMap: true,
  },
  plugins: [createTypeCheckPlugin(), writeExistingViewerTemplates()],
});
