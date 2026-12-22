import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { defineConfig } from '@rsbuild/core';
import { pluginLess } from '@rsbuild/plugin-less';
import { pluginNodePolyfill } from '@rsbuild/plugin-node-polyfill';
import { pluginReact } from '@rsbuild/plugin-react';
import { pluginSvgr } from '@rsbuild/plugin-svgr';
import { pluginWorkspaceDev } from 'rsbuild-plugin-workspace-dev';
import { syncCoreReportTemplateModules } from '../../scripts/report-template-utils.mjs';
import {
  commonIgnoreWarnings,
  createTypeCheckPlugin,
} from '../../scripts/rsbuild-utils.ts';

// Read all JSON files from test-data directory
const testDataDir = path.join(__dirname, 'test-data');
const jsonFiles = fs
  .readdirSync(testDataDir)
  .filter((file) => file.endsWith('.json'));
const allTestData = jsonFiles.map((file) => {
  const filePath = path.join(testDataDir, file);
  const fixture = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as {
    dump: {
      groupDescription?: string;
      groupName?: string;
    };
    images: Record<string, string>;
  };
  return {
    fileName: file,
    fixture,
  };
});

function compressInlineBundleHtml(htmlPath: string): void {
  const original = fs.readFileSync(htmlPath, 'utf-8');
  const executableScripts: string[] = [];
  const scriptRegex = /<script([^>]*)>([\s\S]*?)<\/script>/gi;

  const stripped = original.replace(scriptRegex, (full, attrs, body) => {
    const attrText = String(attrs);
    if (/(?:^|\s)src\s*=/i.test(attrText)) {
      return full;
    }
    const typeMatch = attrText.match(/(?:^|\s)type\s*=\s*["']([^"']+)["']/i);
    const type = typeMatch?.[1]?.toLowerCase();
    const isClassicJs =
      !type || type === 'text/javascript' || type === 'application/javascript';
    if (!isClassicJs || !String(body).trim()) {
      return full;
    }
    executableScripts.push(String(body));
    return '';
  });

  if (executableScripts.length === 0) return;

  const combinedJs = executableScripts.join(';\n');
  const compressedBase64 = gzipSync(Buffer.from(combinedJs, 'utf-8'), {
    level: 9,
  }).toString('base64');

  const bootstrap =
    '<script>(async()=>{try{const e=document.querySelector(\'script[type="application/x-midscene-bundle"]\');if(!e)return;const r=e.textContent.trim();e.remove();if(typeof DecompressionStream!=="function")throw new Error("This browser does not support DecompressionStream(gzip) required by Midscene reports.");const b=Uint8Array.from(atob(r),c=>c.charCodeAt(0));const t=await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip"))).text();const s=document.createElement("script");s.textContent=t;document.body.appendChild(s)}catch(err){const p=document.createElement("pre");p.style.cssText="padding:24px;font-family:monospace;color:#b91c1c";p.textContent="Failed to initialize Midscene report: "+(err&&err.message?err.message:String(err));document.body.appendChild(p)}})();</script>';
  const payloadTag = `<script type="application/x-midscene-bundle" data-encoding="gzip-base64">${compressedBase64}</script>${bootstrap}`;

  const schemaMeta =
    '<meta name="midscene-report-schema" content="midscene_web_dump midscene_test_run_dump">';
  const headEndIdx = stripped.indexOf('</head>');
  const withSchemaMeta =
    headEndIdx >= 0
      ? `${stripped.slice(0, headEndIdx)}${schemaMeta}${stripped.slice(headEndIdx)}`
      : `${schemaMeta}${stripped}`;

  const bodyEndIdx = withSchemaMeta.lastIndexOf('</body>');
  const compressedHtml =
    bodyEndIdx >= 0
      ? `${withSchemaMeta.slice(0, bodyEndIdx)}${payloadTag}${withSchemaMeta.slice(bodyEndIdx)}`
      : `${withSchemaMeta}${payloadTag}`;

  fs.writeFileSync(htmlPath, compressedHtml, 'utf-8');
  console.log(
    `[@midscene/report] Compressed report template HTML: ${(Buffer.byteLength(original, 'utf-8') / 1024).toFixed(1)} KB -> ${(Buffer.byteLength(compressedHtml, 'utf-8') / 1024).toFixed(1)} KB`,
  );
}

const writeReportTemplate = () => ({
  name: 'write-report-template',
  setup(api: {
    onAfterBuild: (
      arg0: ({ stats }: { stats?: { hasErrors: () => boolean } }) => void,
    ) => void;
  }) {
    api.onAfterBuild(({ stats }) => {
      if (stats?.hasErrors()) return;
      const distHtmlPath = path.join(__dirname, 'dist/index.html');
      if (fs.existsSync(distHtmlPath)) {
        compressInlineBundleHtml(distHtmlPath);
      }
      const writtenFiles = syncCoreReportTemplateModules();
      console.log(
        `[@midscene/report] Report template written to ${writtenFiles.length} core module(s).`,
      );
    });
  },
});

const unusedNodeBuiltins = [
  'child_process',
  'cluster',
  'crypto',
  'dgram',
  'dns',
  'fs',
  'fs/promises',
  'http',
  'https',
  'net',
  'os',
  'readline',
  'repl',
  'tls',
  'tty',
  'vm',
  'worker_threads',
  'zlib',
];

const emptyNodeStubAliases = Object.fromEntries(
  unusedNodeBuiltins.flatMap((mod) => [
    [mod, false],
    [`node:${mod}`, false],
  ]),
);

export default defineConfig({
  html: {
    template: './template/index.html',
    templateParameters: {
      faviconDataUri: `data:image/png;base64,${fs
        .readFileSync(path.join(__dirname, 'src/assets/favicon-32x32.png'))
        .toString('base64')}`,
    },
    inject: 'body',
    tags:
      process.env.NODE_ENV === 'development'
        ? allTestData.flatMap((item, index) => [
            ...Object.entries(item.fixture.images).map(([id, dataUri]) => ({
              tag: 'script',
              attrs: {
                type: 'midscene-image',
                'data-id': id,
              },
              children: dataUri,
            })),
            {
              tag: 'script',
              attrs: {
                type: 'midscene_web_dump',
                playwright_test_description: item.fixture.dump.groupDescription,
                playwright_test_id: `id-${index}`,
                playwright_test_title: item.fixture.dump.groupName,
                playwright_test_status: 'passed',
                playwright_test_duration: Math.round(
                  Math.random() * 100000,
                ).toString(),
              },
              children: JSON.stringify(item.fixture.dump),
            },
          ])
        : [],
  },
  source: {
    tsconfigPath: 'tsconfig.build.json',
    define: {
      // Identify this bundle as the Report Viewer build. Consumers can use
      // this build context without changing standalone Playground or SDK builds.
      __MIDSCENE_REPORT_BUILD__: 'true',
    },
  },
  resolve: {
    alias: {
      async_hooks: path.join(
        __dirname,
        '../../packages/shared/src/polyfills/async-hooks.ts',
      ),
      ...emptyNodeStubAliases,
    },
  },
  dev: {
    writeToDisk: true,
  },
  tools: {
    rspack: {
      module: {
        rules: [
          {
            test: /\.(woff2|png|svg)$/,
            include: path.join(__dirname, 'src/components/test-runner/assets'),
            type: 'asset/inline',
          },
          {
            test: /\.webp$/,
            include: path.join(__dirname, 'src/assets'),
            type: 'asset/inline',
          },
        ],
        parser: {
          javascript: {
            dynamicImportMode: 'eager',
          },
        },
      },
      externals: ['sharp'],
      ignoreWarnings: commonIgnoreWarnings,
    },
  },
  output: {
    assetPrefix: './',
    inlineScripts: true,
    injectStyles: true,
  },
  plugins: [
    pluginReact(),
    pluginLess(),
    pluginNodePolyfill({
      exclude: unusedNodeBuiltins,
    }),
    pluginSvgr(),
    writeReportTemplate(),
    createTypeCheckPlugin(),
    pluginWorkspaceDev({
      projects: {
        '@midscene/report': {
          skip: true,
        },
      },
    }),
  ],
});
