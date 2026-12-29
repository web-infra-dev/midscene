import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from '@rspress/core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: path.join(__dirname, 'embed-docs'),
  outDir: path.join(__dirname, 'doc_build_embed'),
  themeDir: path.join(__dirname, 'theme-embed'),
  lang: 'zh',
  title: 'Midscene 支持的模型',
  search: false,
  llms: false,
  markdown: {
    link: {
      checkDeadLinks: false,
    },
  },
  builderConfig: {
    html: {
      inject: 'body',
      scriptLoading: 'blocking',
    },
    output: {
      inlineScripts: true,
      inlineStyles: true,
      dataUriLimit: Number.MAX_SAFE_INTEGER,
    },
    splitChunks: false,
  },
});
