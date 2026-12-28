import nodePath from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AdditionalPage, RspressPlugin } from '@rspress/core';
import {
  type ModelManifestId,
  modelApiSetupRoute,
  modelManifest,
  modelManifestIds,
} from '../theme/components/model-manifest';

const docsRoot = nodePath.join(
  nodePath.dirname(fileURLToPath(import.meta.url)),
  '../docs',
);

const quote = (value: string) => JSON.stringify(value);

type Lang = 'en' | 'zh';

function pageTitle(lang: Lang, id: ModelManifestId): string {
  const name = modelManifest[id].title[lang];
  return lang === 'zh'
    ? `使用模型 API Key：${name}`
    : `Use a model API key: ${name}`;
}

function pageDescription(lang: Lang, id: ModelManifestId): string {
  const entry = modelManifest[id];
  const name = entry.title[lang];
  return lang === 'zh'
    ? `在 Midscene 中配置 ${name}（推荐模型 ${entry.recommendedLabel}）的 API Key 与环境变量。`
    : `Configure ${name} (recommended: ${entry.recommendedLabel}) with an API key and environment variables in Midscene.`;
}

export function modelApiSetupPageContent(
  lang: Lang,
  id: ModelManifestId,
): string {
  const bodyFragment = `${docsRoot}/${lang}/common/model-api-setup-body.mdx`;
  const title = pageTitle(lang, id);
  const description = pageDescription(lang, id);

  const heading = lang === 'zh' ? '使用模型 API Key' : 'Use a model API key';

  return `---
title: ${quote(title)}
description: ${quote(description)}
---

import Body from ${quote(bodyFragment)};

# ${heading}

<Body activeModel=${quote(id)} />
`;
}

export function modelApiSetupPages(): AdditionalPage[] {
  return (['en', 'zh'] as const).flatMap((lang) =>
    modelManifestIds.map((id) => ({
      routePath: modelApiSetupRoute(lang, id),
      content: modelApiSetupPageContent(lang, id),
    })),
  );
}

export function pluginModelApiSetupPages(): RspressPlugin {
  return {
    name: 'midscene-model-api-setup-pages',
    addPages: () => modelApiSetupPages(),
  };
}
