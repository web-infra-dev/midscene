export interface ReplayViewerPixelBbox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ReplayViewerBox {
  left: number;
  top: number;
  width: number;
  height: number;
  pixelBbox: ReplayViewerPixelBbox;
  label?: string;
  controlType?: string;
  nearTop?: boolean;
  dashed?: boolean;
}

export interface ReplayViewerPoint {
  left: number;
  top: number;
  x: number;
  y: number;
  label?: string;
}

export interface ReplayViewerReference {
  box: ReplayViewerBox;
  controlType: string;
  targetIs: string[];
}

export interface ReplayViewerFrame {
  relativePath: string;
  url: string;
  width: number;
  height: number;
}

export interface ReplayViewerEcho {
  pointKey: string;
  desc?: string;
  controlType: string;
  queryBox: ReplayViewerBox;
  references: ReplayViewerReference[];
}

export interface ReplayViewerStep {
  index: number;
  action: string;
  /** Human-readable action verb shown first in the story timeline (e.g. "输入", "点击"). */
  verbLabel: string;
  /** Target element or action object (e.g. "百度首页中央搜索框"). */
  targetLabel: string;
  /** Optional typed value for Input / key for KeyboardPress / direction for Scroll. */
  actionDetail?: string;
  /** Full single-line story sentence (e.g. '输入 "Midscene" · 百度首页中央搜索框'). */
  title: string;
  desc?: string;
  param?: Record<string, unknown>;
  paramSummary: string;
  beforeFrame: ReplayViewerFrame;
  afterFrame: ReplayViewerFrame;
  locatePoint?: ReplayViewerPoint;
  extraPoints?: ReplayViewerPoint[];
  echo?: ReplayViewerEcho;
  yamlLines: string[];
}

export interface ReplayViewerData {
  fileName: string;
  filePath: string;
  schemaVersion: 1;
  title: string;
  instruction: string;
  serveCommand: string;
  rawYaml: string;
  headerYamlLines: string[];
  steps: ReplayViewerStep[];
}
