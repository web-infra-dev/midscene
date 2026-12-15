import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { JsonView, allExpanded, defaultStyles } from 'react-json-view-lite';
import 'react-json-view-lite/dist/index.css';

window.renderStoryJsonView = (container, story, onImagePreview) => {
  const images = new Map();
  function preview(value, path = []) {
    if (typeof value === 'string' && value.startsWith('data:image/')) {
      const title = path.slice(0, -1).join('.');
      const label = `预览截图：${title}`;
      const image = path.slice(0, -1).reduce((node, key) => node[key], story);
      images.set(JSON.stringify(label), { image, title });
      return label;
    }
    if (Array.isArray(value)) {
      return value.map((item, index) => preview(item, [...path, index]));
    }
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [
          key,
          preview(item, [...path, key]),
        ]),
      );
    }
    return value;
  }

  const data = preview(story);
  // JsonView 没有自定义值渲染接口；只增强图片占位值，折叠后重新展开也适用。
  const observer = new MutationObserver(() => {
    for (const node of container.querySelectorAll('.story-json-string')) {
      const source = images.get(node.textContent);
      if (!source || node.querySelector('button')) {
        continue;
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('aria-haspopup', 'dialog');
      button.textContent = JSON.parse(node.textContent);
      button.addEventListener('click', () =>
        onImagePreview(source.image, source.title),
      );
      node.replaceChildren(button);
    }
  });
  observer.observe(container, { childList: true, subtree: true });
  createRoot(container).render(
    createElement(JsonView, {
      data,
      style: {
        ...defaultStyles,
        stringValue: 'story-json-string',
        quotesForFieldNames: true,
      },
      shouldExpandNode: allExpanded,
      clickToExpandNode: true,
      'aria-label': '路书 JSON 数据',
    }),
  );
  window.addEventListener('pagehide', (event) => {
    if (!event.persisted) {
      observer.disconnect();
    }
  });
};
