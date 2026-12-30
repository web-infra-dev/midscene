import { LayoutGrid } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { PlaybookApp } from './PlaybookApp';
import './skins/midscene-palettes.css';
import './skins/showcase.css';

interface SkinMeta {
  id: string;
  group: 'base' | 'console';
  name: string;
  badge: string;
  summary: string;
  swatches: string[];
}

const FINALIST_SKINS: SkinMeta[] = [
  {
    id: 'base-report',
    group: 'base',
    name: '基准版 · Report 官方蓝',
    badge: '基准版',
    summary:
      '沿用 Midscene Report 官方色盘（#4f78ff 主蓝 / #f4f5f7 冷灰底 / #24a148 验证绿），温和通透、与测试报告同源。',
    swatches: ['#f4f5f7', '#ffffff', '#1d1d1f', '#4f78ff'],
  },
  {
    id: 'console-report',
    group: 'console',
    name: '单色控制台 · Report 钴蓝',
    badge: '单色控制台',
    summary:
      '保留精密反色编号芯片与发丝边框，焦点与选中态呼应 Midscene Report 钴蓝（#4f78ff），工具感与品牌感兼得。',
    swatches: ['#f4f5f8', '#161b26', '#4f78ff', '#24a148'],
  },
  {
    id: 'console-graphite',
    group: 'console',
    name: '单色控制台 · 蓝调石墨',
    badge: '单色控制台',
    summary:
      '最克制的冷蓝调石墨单色风格（#182032 深蓝黑反色芯片 + #3b6cf5 细节钴蓝点缀），低调耐看且与 Logo 融为一体。',
    swatches: ['#f6f7fa', '#182032', '#3b6cf5', '#1e9454'],
  },
];

export function SkinShowcaseApp() {
  const [activeId, setActiveId] = useState<string>('console-graphite');
  const [showOverview, setShowOverview] = useState<boolean>(false);

  const activeSkin: SkinMeta =
    FINALIST_SKINS.find((s: SkinMeta) => s.id === activeId) ??
    FINALIST_SKINS[0];

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const idx: number = Number(e.key) - 1;
      if (idx >= 0 && idx < FINALIST_SKINS.length) {
        setShowOverview(false);
        setActiveId(FINALIST_SKINS[idx].id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const selectSkin = (id: string) => {
    setActiveId(id);
    setShowOverview(false);
  };

  return (
    <div className="sk-root">
      <nav className="sk-bar" aria-label="3 套候选皮肤切换栏">
        <div className="sk-bar-left">
          <button
            type="button"
            className={`sk-tab${showOverview ? ' is-on' : ''}`}
            aria-pressed={showOverview}
            onClick={() => setShowOverview((prev: boolean) => !prev)}
          >
            <LayoutGrid size={13} strokeWidth={1.8} />
            <span>总览 (3)</span>
          </button>

          <div className="sk-grp">
            {FINALIST_SKINS.map((skin: SkinMeta, index: number) => (
              <button
                type="button"
                key={skin.id}
                className={`sk-tab${!showOverview && activeId === skin.id ? ' is-on' : ''}`}
                aria-pressed={!showOverview && activeId === skin.id}
                onClick={() => selectSkin(skin.id)}
              >
                <span className="sk-dots" aria-hidden="true">
                  <i
                    className="sk-dot"
                    style={{ background: skin.swatches[1] }}
                  />
                  <i
                    className="sk-dot"
                    style={{ background: skin.swatches[2] }}
                  />
                </span>
                <span>
                  {index + 1}. {skin.name}
                </span>
              </button>
            ))}
          </div>
        </div>

        <span className="sk-note" title={activeSkin.summary}>
          {showOverview ? '按数字键 1–3 快速切换对比' : activeSkin.summary}
        </span>
      </nav>

      {showOverview ? (
        <main className="sk-gallery">
          <div className="sk-gallery-in">
            <header className="sk-gallery-head">
              <h1>Midscene 操作路书 · 3 套最终候选皮肤对比</h1>
              <p>
                已完成标注标签与框体的一体无缝切角融合、左栏左右双边线 0px
                对齐与键盘快捷键精修。按数字键 1–3
                或点击下方卡片实时切换对比（均含亮/暗色模式）。
              </p>
            </header>

            <section className="sk-cards" aria-label="候选皮肤卡片">
              {FINALIST_SKINS.map((skin: SkinMeta, index: number) => (
                <button
                  type="button"
                  key={skin.id}
                  className="sk-card"
                  onClick={() => selectSkin(skin.id)}
                >
                  <div className="sk-card-top">
                    <span className="sk-card-author">{skin.badge}</span>
                    <span className="sk-card-key">键 {index + 1}</span>
                  </div>
                  <h2 className="sk-card-title">{skin.name}</h2>
                  <p className="sk-card-desc">{skin.summary}</p>
                  <div className="sk-swatches" aria-label="色板预览">
                    {skin.swatches.map((hex: string) => (
                      <span
                        key={hex}
                        className="sk-swatch-chip"
                        style={{ background: hex }}
                        title={hex}
                      />
                    ))}
                  </div>
                </button>
              ))}
            </section>
          </div>
        </main>
      ) : (
        <PlaybookApp skin={activeId} embedded />
      )}
    </div>
  );
}
