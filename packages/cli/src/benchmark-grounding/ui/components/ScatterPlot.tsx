import { clamp, partition, sumBy } from 'es-toolkit';
import {
  type CSSProperties,
  type ComponentPropsWithoutRef,
  type ComponentType,
  type FocusEvent,
  Fragment,
  type MouseEvent,
  createContext,
  memo,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import {
  CartesianGrid,
  type LabelProps,
  ReferenceLine,
  ResponsiveContainer,
  ScatterChart,
  XAxis,
  YAxis,
  ZIndexLayer,
  useChartHeight,
  useChartWidth,
  usePlotArea,
  useXAxisScale,
  useYAxisScale,
} from 'recharts';

import {
  type ModelBadge,
  type ReportChart,
  type ReportScatterPoint,
  formatEconomy,
  scatterThresholds,
} from '../../core/overview';
import highestAccuracyIcon from '../assets/accuracy.svg';
import highestBalanceIcon from '../assets/balance.svg';
import highestEconomyIcon from '../assets/economy.svg';
import fastestIcon from '../assets/performance.svg';
import { testcasePath } from '../types';
import '../scatter.css';
import { MetricHelp, performanceHelp } from './MetricHelp';

const modelBadges = {
  accuracy: { label: 'Highest accuracy', icon: highestAccuracyIcon },
  performance: { label: 'Fastest', icon: fastestIcon },
  economy: { label: 'Highest economy', icon: highestEconomyIcon },
  balance: {
    label: 'Highest balance',
    icon: highestBalanceIcon,
  },
};

function measureScatterLabel(
  model: string,
  icon: string | undefined,
  context: CanvasRenderingContext2D | null,
) {
  const inset = icon ? 36 : 16;
  const measure = (text: string) => {
    const metrics = context?.measureText(text);
    return metrics
      ? metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight
      : Array.from(text).length * 6;
  };
  const characters = Array.from(model);
  const end =
    measure(model) + inset > 220
      ? characters.findIndex(
          (_, i) =>
            measure(`${characters.slice(0, i + 1).join('')}…`) + inset > 220,
        )
      : -1;
  const label = end < 0 ? model : `${characters.slice(0, end).join('')}…`;
  const metrics = context?.measureText(label);
  return {
    icon,
    label,
    width: Math.max(
      22,
      (metrics
        ? metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight
        : measure(label)) + inset,
    ),
    textOffsetX: metrics?.actualBoundingBoxLeft ?? 0,
    textBaseline: metrics
      ? (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2
      : 3,
  };
}

type ScatterPoint = ReportScatterPoint & {
  plotX: number;
  plotY: number;
  label: string;
  width: number;
  textOffsetX: number;
  textBaseline: number;
};

export const MatchingModelsContext = createContext<ReadonlySet<string> | null>(
  null,
);
const activeLabelScale = 1.12;
const labelHeight = 22;
const labelGap = 14;
const badgeSize = 16;
const badgeCornerOffset = 1;
const badgeCenterY = -labelHeight / 2 + badgeCornerOffset;
const badgeLeftInset = badgeSize / 2 - badgeCornerOffset;
const scatterMargin = { top: 40, right: 30, bottom: 38, left: 16 };
const briefScale = 0.8;
const briefScatterMargin = {
  ...scatterMargin,
  bottom: scatterMargin.bottom - 5,
  left: scatterMargin.left - 4 / briefScale,
};
const scatterYAxisWidth = 64;

const maxPerformance = 5;

function capsulePadding(points: ScatterPoint[], plotWidth: number) {
  const minDataWidth = 32;
  const padding = { left: 0, right: 0 };
  let width = Math.max(minDataWidth, plotWidth);
  // Adding padding moves capsule centers closer together. Include the
  // enlarged label and badge until both edges fit.
  for (;;) {
    for (const point of points) {
      const x = (point.plotX / maxPerformance) * width;
      const halfWidth = (point.width * activeLabelScale) / 2 + 2;
      const badge = point.badges.length ? badgeLeftInset * activeLabelScale : 0;
      padding.left = Math.max(padding.left, Math.ceil(halfWidth + badge - x));
      padding.right = Math.max(padding.right, Math.ceil(x + halfWidth - width));
    }
    const nextWidth = Math.max(
      minDataWidth,
      plotWidth - padding.left - padding.right,
    );
    if (nextWidth >= width) break;
    width = nextWidth;
  }
  return { padding, minPlotWidth: minDataWidth + padding.left + padding.right };
}

const quadrants = [
  {
    zh: ['黄金象限', '高准确率 · 低延迟'],
    en: ['Top-Tier', 'High accuracy', 'Low latency'],
    color: '#08785f',
  },
  {
    zh: ['慢速高精', '高准确率 · 较慢响应'],
    en: ['Heavy-Weighted', 'High accuracy', 'High latency'],
    color: '#455fb5',
  },
  {
    zh: ['轻量快速', '较低准确率 · 快速响应'],
    en: ['Light-Weighted', 'Low accuracy', 'Low latency'],
    color: '#a06109',
  },
  {
    zh: ['性能欠佳', '较低准确率 · 较慢响应'],
    en: ['Suboptimal', 'Low accuracy', 'High latency'],
    color: '#b45338',
  },
];

function ScatterQuadrants({ points }: { points: ScatterPoint[] }) {
  const plot = usePlotArea();
  const xScale = useXAxisScale();
  const yScale = useYAxisScale();
  const fade = useId();
  if (!plot?.width || !plot.height || !xScale || !yScale) return null;

  const centerX = xScale(scatterThresholds.performance);
  const centerY = yScale(scatterThresholds.accuracy);
  if (centerX === undefined || centerY === undefined) return null;
  const left = centerX - plot.x;
  const top = centerY - plot.y;
  const right = plot.width - left;
  const bottom = plot.height - top;
  if (left < 0 || top < 0 || right < 0 || bottom < 0) return null;
  const obstacles = points.flatMap(({ plotX, plotY, width, badges }) => {
    const cx = xScale(plotX)! - plot.x;
    const cy = yScale(plotY)! - plot.y;
    const half = (width * activeLabelScale) / 2;
    const badge = badges.length ? badgeLeftInset * activeLabelScale : 0;
    const halfHeight = (labelHeight * activeLabelScale) / 2;
    const center = cy + labelGap + labelHeight / 2;
    // Leave the space beside the dot and connector available for captions.
    return [
      { left: cx - 6, right: cx + 6, top: cy - 6, bottom: center },
      {
        left: cx - half - badge,
        right: cx + half,
        top: center - halfHeight - badge,
        bottom: center + halfHeight,
      },
    ];
  });
  const requestedLang = new URLSearchParams(window.location.search).get('lang');
  const lang =
    requestedLang === 'zh' || (requestedLang || navigator.language) === 'zh-CN'
      ? 'zh'
      : 'en';
  // Top-Tier starts at the plot's top left. The other labels start at
  // their quadrant's bottom right.
  const positions = [
    { x: 0, y: 0, width: left, height: top },
    { x: plot.width, y: top, width: right, height: top },
    { x: left, y: plot.height, width: left, height: bottom },
    { x: plot.width, y: plot.height, width: right, height: bottom },
  ].map(({ x: anchorX, y: anchorY, width, height }, index) => {
    const topLeft = index === 0;
    const blocks = obstacles
      .map((b) => ({
        left: topLeft ? b.left : anchorX - b.right,
        right: topLeft ? b.right : anchorX - b.left,
        top: topLeft ? b.top : anchorY - b.bottom,
        bottom: topLeft ? b.bottom : anchorY - b.top,
      }))
      .filter(
        (b) => b.right > 0 && b.left < width && b.bottom > 0 && b.top < height,
      )
      .sort((a, b) => a.left - b.left);

    // Tighten spacing when needed, keeping the title and description sizes fixed.
    const lines = quadrants[index][lang];
    const longTitle = lines[0].length > 12;
    const fullWidth = topLeft
      ? lang === 'zh'
        ? 104
        : 92
      : longTitle
        ? 140
        : 132;
    for (const compact of [false, true]) {
      const margin = compact ? 3 : 14;
      const gap = compact || topLeft ? 2 : 10;
      const lineHeight = compact ? 16 : 18;
      const labelWidth = compact ? (topLeft ? 72 : 104) : fullWidth;
      const labelHeight = 22 + (lines.length - 1) * lineHeight;
      let best: { x: number; y: number; distance: number } | undefined;
      for (const y of [margin, ...blocks.map((b) => b.bottom + gap)]) {
        if (y < margin || y + labelHeight + gap > height) continue;
        let x = margin;
        for (const b of blocks) {
          if (b.left >= x + labelWidth + gap) break;
          if (b.bottom + gap > y && b.top < y + labelHeight + gap)
            x = Math.max(x, b.right + gap);
        }
        if (x + labelWidth + gap > width) continue;
        // Stay close to the chosen edge if a capsule blocks the corner.
        const distance = index === 1 ? x * x + 4 * y * y : 4 * x * x + y * y;
        if (!best || distance < best.distance) best = { x, y, distance };
      }
      if (!best) continue;
      const labelTop = topLeft ? best.y : anchorY - best.y - labelHeight;
      return {
        topLeft,
        lines,
        lineHeight,
        textWidth: compact ? labelWidth : undefined,
        fittedLine: lang === 'zh' || topLeft ? 1 : longTitle ? 0 : -1,
        x: topLeft ? best.x : anchorX - best.x,
        y: labelTop + 17,
      };
    }
    return null;
  });
  return (
    <ZIndexLayer zIndex={-110}>
      <g
        className="scatter-quadrants"
        transform={`translate(${plot.x} ${plot.y})`}
        pointerEvents="none"
      >
        <rect width={left} height={top} fill="#e4f6ee" />
        <rect x={left} width={right} height={top} fill="#eaf0ff" />
        <rect y={top} width={left} height={bottom} fill="#fff8dc" />
        <rect x={left} y={top} width={right} height={bottom} fill="#fbeee8" />
        <radialGradient
          id={fade}
          cx={left / plot.width}
          cy={top / plot.height}
          r="80%"
        >
          <stop stopColor="white" stopOpacity={0.65} />
          <stop offset="1" stopColor="white" stopOpacity={0} />
        </radialGradient>
        <rect width={plot.width} height={plot.height} fill={`url(#${fade})`} />
        {quadrants.map((quadrant, index) => {
          const position = positions[index];
          if (!position) return null;
          const { topLeft, x, y, lines, lineHeight } = position;
          return (
            <g
              key={lines[0]}
              className="scatter-quadrant-label"
              transform={`translate(${x} ${y})`}
              textAnchor={topLeft ? 'start' : 'end'}
              lang={lang}
            >
              <title>{lines[0]}</title>
              {lines.map((line, i) => (
                <text
                  key={line}
                  y={i * lineHeight}
                  textLength={
                    i === position.fittedLine ? position.textWidth : undefined
                  }
                  lengthAdjust="spacingAndGlyphs"
                  fontSize={i === 0 ? 16 : 13}
                  fontWeight={i === 0 ? 650 : 400}
                  fill={i === 0 ? quadrant.color : '#526176'}
                >
                  {line}
                </text>
              ))}
            </g>
          );
        })}
      </g>
    </ZIndexLayer>
  );
}

export type ScatterLinkProps = ComponentPropsWithoutRef<'a'> & { href: string };

type PlottedMarker = { point: ScatterPoint; x: number; y: number; id: string };

const ModelScatterLayer = memo(function ModelScatterLayer({
  points,
  container,
  firstTestcase,
  onOpenTestcase,
  LinkComponent,
}: {
  points: ScatterPoint[];
  container: { readonly current: HTMLDivElement | null };
  firstTestcase?: string;
  onOpenTestcase?: () => void;
  LinkComponent: ComponentType<ScatterLinkProps>;
}) {
  const filteredModels = useContext(MatchingModelsContext);
  const matchingModels = useMemo(
    () => filteredModels ?? new Set(points.map(({ model }) => model)),
    [filteredModels, points],
  );
  const chartWidth = useChartWidth();
  const chartHeight = useChartHeight();
  const plot = usePlotArea();
  const xScale = useXAxisScale();
  const yScale = useYAxisScale();
  const markId = useId();
  const [hover, setHover] = useState<{
    model: string;
    onLabel: boolean;
  } | null>(null);
  const [focusedModel, setFocusedModel] = useState<string | null>(null);

  const hoveredModel = hover && matchingModels.has(hover.model) ? hover : null;
  const activeModel = hoveredModel?.model ?? focusedModel;
  const plotted = useMemo(
    () =>
      points.flatMap<PlottedMarker>((point, index) => {
        const x = xScale?.(point.plotX);
        const y = yScale?.(point.plotY);
        return x === undefined || y === undefined
          ? []
          : [{ point, x, y, id: `${markId}-${index}` }];
      }),
    [points, xScale, yScale, markId],
  );
  const paintOrder = useMemo(() => {
    const [matching, dimmed] = partition(plotted, ({ point }) =>
      matchingModels.has(point.model),
    );
    return [...dimmed, ...matching];
  }, [plotted, matchingModels]);
  const active = plotted.find(
    ({ point }) =>
      point.model === activeModel && matchingModels.has(point.model),
  );
  const portal = container.current;
  const tooltipStyle = (() => {
    if (!active || chartWidth === undefined || chartHeight === undefined)
      return null;
    const { point, x, y } = active;
    const openLeft = x > chartWidth / 2;
    const offset = hoveredModel?.onLabel
      ? (point.width / 2 +
          (openLeft && point.badges.length ? badgeLeftInset : 0)) *
          activeLabelScale +
        4
      : 10;
    const anchorY =
      y + (hoveredModel?.onLabel ? labelGap + labelHeight / 2 : 0);
    const left = openLeft ? `calc(${x - offset}px - 100%)` : `${x + offset}px`;
    return {
      width: Math.min(250, chartWidth - 16),
      transform: `translate(clamp(8px, ${left}, calc(${chartWidth - 8}px - 100%)), clamp(8px, calc(${anchorY}px - 50%), calc(${chartHeight - 8}px - 100%)))`,
    };
  })();
  const coincident = active
    ? points.filter(
        ({ performance, accuracy }) =>
          performance === active.point.performance &&
          accuracy === active.point.accuracy,
      )
    : [];
  const tooltipBadge = (badge: ModelBadge) =>
    active?.point.badges.includes(badge) && (
      <img
        data-badge={badge}
        src={modelBadges[badge].icon}
        alt={modelBadges[badge].label}
        width={badgeSize}
        height={badgeSize}
      />
    );

  return (
    <>
      <ZIndexLayer zIndex={1201}>
        {active && plot && (
          <path
            d={`M ${plot.x} ${active.y} H ${plot.x + plot.width} M ${active.x} ${plot.y} V ${plot.y + plot.height}`}
            fill="none"
            stroke="#94a3b8"
            strokeDasharray="4 4"
            pointerEvents="none"
          />
        )}
        <g
          onPointerOver={(event) => {
            if (
              event.pointerType === 'touch' ||
              !(event.target instanceof Element)
            )
              return;
            const model = event.target
              .closest('[data-model]')
              ?.getAttribute('data-model');
            if (!model || !matchingModels.has(model)) return;
            const onLabel = event.target.hasAttribute('data-label-hit-area');
            if (hover?.model !== model || hover.onLabel !== onLabel) {
              setHover({ model, onLabel });
              if (focusedModel) setFocusedModel(null);
            }
          }}
          onPointerOut={(event) => {
            const next = event.relatedTarget;
            if (!(next instanceof Node) || !event.currentTarget.contains(next))
              setHover(null);
          }}
          onPointerDown={() => setFocusedModel(null)}
          onPointerCancel={() => setHover(null)}
        >
          {paintOrder.map(({ point, x, y, id }) => {
            const matchesFilters = matchingModels.has(point.model);
            const isActive = active?.point === point;
            const isHovered = hoveredModel?.model === point.model;
            const color = matchesFilters ? point.color : '#94a3b8';
            const radius = isActive ? 6 : 4.5;
            const labelTop = y + labelGap;
            const labelLeft = -point.width / 2;
            // Extend the connector into the capsule so it stays attached as it scales.
            const labelCenter = labelTop + labelHeight / 2;
            const badge = point.badges[0];
            const badgeCenterX = labelLeft + badgeCornerOffset;
            const path = testcasePath(firstTestcase, point.model);
            const linkProps = {
              className: 'scatter-model-link',
              'data-model': point.model,
              'data-matches-filters': matchesFilters,
              'aria-label': `View details for ${point.model}`,
              'aria-disabled': matchesFilters ? undefined : true,
              tabIndex: matchesFilters ? 0 : -1,
              onFocus: (event: FocusEvent<Element>) => {
                if (event.currentTarget.matches(':focus-visible'))
                  setFocusedModel(point.model);
              },
              onBlur: () => setFocusedModel(null),
              onClick: (event: MouseEvent<Element>) => {
                if (matchesFilters) onOpenTestcase?.();
                else event.preventDefault();
              },
            };
            const marker = (
              <Fragment key={point.model}>
                <circle cx={x} cy={y} r={12} fill="transparent" />
                <line
                  x1={x}
                  x2={x}
                  y1={y}
                  y2={labelCenter}
                  stroke="transparent"
                  strokeWidth={10}
                />
                <rect
                  data-label-hit-area=""
                  x={x + labelLeft}
                  y={labelTop}
                  width={point.width}
                  height={labelHeight}
                  rx={labelHeight / 2}
                  fill="transparent"
                />
                {badge && (
                  <circle
                    data-label-hit-area=""
                    cx={x + badgeCenterX}
                    cy={labelCenter + badgeCenterY}
                    r={badgeSize / 2}
                    fill="transparent"
                  />
                )}
                <g opacity={isHovered ? 0 : undefined} pointerEvents="none">
                  <g id={id}>
                    <line
                      className="scatter-model-connector"
                      x1={x}
                      x2={x}
                      y1={y + radius}
                      y2={labelCenter}
                      stroke={color}
                      strokeWidth={isActive ? 2.4 : 1.4}
                    />
                    <circle
                      className="scatter-model-dot"
                      cx={x}
                      cy={y}
                      r={radius}
                      fill={color}
                      stroke="#fff"
                      strokeWidth={1.5}
                    />
                    <g
                      className="scatter-model-label"
                      transform={`translate(${x}, ${labelCenter})`}
                    >
                      <g
                        className="scatter-model-label-inner"
                        data-active={isActive}
                      >
                        <rect
                          x={labelLeft}
                          y={-labelHeight / 2}
                          width={point.width}
                          height={labelHeight}
                          rx={labelHeight / 2}
                          fill={color}
                          stroke="#fff"
                          strokeWidth={1.5}
                        />
                        {point.icon && (
                          <>
                            <circle cx={labelLeft + 13} r={7} fill="#fff" />
                            <image
                              href={point.icon}
                              x={labelLeft + 7}
                              y={-6}
                              width={12}
                              height={12}
                            />
                          </>
                        )}
                        <text
                          x={
                            labelLeft +
                            (point.icon ? 26 : 6) +
                            point.textOffsetX
                          }
                          y={point.textBaseline}
                          fill="#fff"
                          fontFamily="system-ui, sans-serif"
                          fontSize={11}
                          fontWeight={600}
                        >
                          {point.label}
                        </text>
                        {badge && (
                          <image
                            className="scatter-model-badge"
                            data-badge={badge}
                            href={modelBadges[badge].icon}
                            x={badgeCenterX - badgeSize / 2}
                            y={badgeCenterY - badgeSize / 2}
                            width={badgeSize}
                            height={badgeSize}
                          />
                        )}
                      </g>
                    </g>
                  </g>
                </g>
              </Fragment>
            );
            return (
              <LinkComponent key={point.model} {...linkProps} href={path}>
                {marker}
              </LinkComponent>
            );
          })}
          {/* Raise the visual marks without moving the interactive SVG links. */}
          {hoveredModel && active && (
            <use
              className="scatter-hovered-mark"
              href={`#${active.id}`}
              pointerEvents="none"
            />
          )}
        </g>
      </ZIndexLayer>
      {active &&
        portal &&
        tooltipStyle &&
        createPortal(
          <div className="performance-tooltip" style={tooltipStyle}>
            <strong>{active.point.model}</strong>
            <dl>
              <div>
                <dt>
                  Accuracy
                  {tooltipBadge('accuracy')}
                </dt>
                <dd>
                  {active.point.accuracy.toLocaleString('en-US', {
                    maximumFractionDigits: 1,
                  })}
                  %
                  {active.point.coverage && (
                    <>
                      <br />
                      <span>
                        {active.point.coverage.recorded} of{' '}
                        {active.point.coverage.total} cases recorded
                      </span>
                    </>
                  )}
                </dd>
              </div>
              <div>
                <dt>
                  Performance
                  {tooltipBadge('performance')}
                </dt>
                <dd>
                  {active.point.performance.toLocaleString('en-US', {
                    maximumFractionDigits: 2,
                  })}{' '}
                  <span>s</span>
                </dd>
              </div>
              <div>
                <dt>
                  Economy
                  {tooltipBadge('economy')}
                </dt>
                <dd>{formatEconomy(active.point.economy)}</dd>
              </div>
              <div>
                <dt>
                  Balance
                  {tooltipBadge('balance')}
                </dt>
                <dd>{active.point.balance?.toFixed(1) ?? 'Unavailable'}</dd>
              </div>
            </dl>
            {coincident.length > 1 && (
              <p>
                Models at this position:{' '}
                {coincident.map(({ model }) => model).join(', ')}
              </p>
            )}
          </div>,
          portal,
        )}
    </>
  );
});

type ScatterViewport = { width: number; height: number };

type ScatterPlotProps = {
  scatter: ReportChart['scatter'];
  firstTestcase?: string;
  onOpenTestcase?: () => void;
  LinkComponent: ComponentType<ScatterLinkProps>;
  brief?: boolean;
};

export const ScatterPlot = memo(function ScatterPlot(props: ScatterPlotProps) {
  const container = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState<ScatterViewport>();
  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    // Measure the available space, independent of the chart's minimum width.
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      if (width <= 0 || height <= 0) return;
      setViewport((previous) =>
        previous?.width === width && previous.height === height
          ? previous
          : { width, height },
      );
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="model-scatter-viewport" ref={container}>
      {viewport && <ScatterPlotContent {...props} viewport={viewport} />}
    </div>
  );
});

function ScatterPlotContent({
  scatter: { points: reportPoints, accuracyDomain },
  firstTestcase,
  onOpenTestcase,
  LinkComponent,
  brief = false,
  viewport,
}: ScatterPlotProps & { viewport: ScatterViewport }) {
  const scatterContainer = useRef<HTMLDivElement | null>(null);
  const points = useMemo(() => {
    const context = document.createElement('canvas').getContext('2d');
    if (context) context.font = '600 11px system-ui, sans-serif';
    return reportPoints.map((point) => ({
      ...point,
      ...measureScatterLabel(point.model, point.icon, context),
      // Keep outliers visible without changing the values shown in the tooltip.
      plotX: clamp(point.performance, 0, maxPerformance),
      plotY: clamp(point.accuracy, ...accuracyDomain),
    }));
  }, [reportPoints, accuracyDomain]);

  const margin = brief ? briefScatterMargin : scatterMargin;
  const reservedWidth = margin.left + scatterYAxisWidth + margin.right;
  // In the scrollable report, allow about five rows of capsules before
  // squeezing them together. The embedded brief always fits its viewport.
  const availableWidth = brief
    ? viewport.width / briefScale
    : Math.max(
        viewport.width,
        Math.min(800, sumBy(points, (p) => p.width) / 5),
      );
  const { padding, minPlotWidth } = capsulePadding(
    points,
    availableWidth - reservedWidth,
  );
  const minWidth = reservedWidth + minPlotWidth;
  const scale = brief ? Math.min(briefScale, viewport.width / minWidth) : 1;
  const size = {
    width: Math.max(availableWidth, minWidth),
    height: viewport.height / scale,
  };
  const style: CSSProperties & { '--brief-chart-scale'?: number } = brief
    ? {
        ...size,
        '--brief-chart-scale': scale,
        transform: `scale(${scale})`,
        transformOrigin: 'top left',
      }
    : size;
  const references = points.length
    ? [
        {
          axis: 'x',
          value: scatterThresholds.performance,
          label: `${scatterThresholds.performance} s`,
        },
        {
          axis: 'y',
          value: scatterThresholds.accuracy,
          label: `${scatterThresholds.accuracy}%`,
        },
      ]
    : [];
  return (
    <div
      className="model-scatter-plot"
      ref={scatterContainer}
      // The markers handle their own hover. Skip Recharts' mousemove work.
      onMouseMoveCapture={(event) => event.stopPropagation()}
      style={style}
    >
      <ResponsiveContainer width={size.width} height={size.height} minWidth={0}>
        <ScatterChart
          data={points}
          margin={margin}
          accessibilityLayer
          aria-label={`Model Performance Overview: Performance from 0 to ${maxPerformance} seconds and Accuracy from ${accuracyDomain[0]}% to ${accuracyDomain[1]}%.`}
        >
          {points.length > 0 && <ScatterQuadrants points={points} />}
          <CartesianGrid
            stroke="#64748b"
            strokeOpacity={0.13}
            strokeDasharray="3 5"
          />
          <XAxis
            type="number"
            dataKey="plotX"
            scale="linear"
            domain={[0, maxPerformance]}
            allowDataOverflow
            padding={padding}
            ticks={[0, 1, 2, 3, 4, 5]}
            interval="preserveStartEnd"
            tick={{ fill: '#748195', fontSize: 11, pointerEvents: 'none' }}
            tickLine={false}
            axisLine={{ stroke: '#dce4ee' }}
            tickMargin={16}
            height={56}
            label={{
              position: 'insideBottom',
              offset: -12,
              content: ({ viewBox, y }: LabelProps) => {
                if (!viewBox || !('x' in viewBox)) return null;
                const directionY = Number(y) - (viewBox.width < 340 ? 18 : 0);
                return (
                  <g
                    className="performance-axis-labels"
                    fill="#526176"
                    fontSize={11}
                  >
                    <text x={viewBox.x} y={directionY} textAnchor="start">
                      ← Faster
                    </text>
                    <foreignObject
                      x={viewBox.x}
                      y={Number(y) - 14}
                      width={viewBox.width}
                      height={22}
                      overflow="visible"
                    >
                      <div className="performance-axis-title">
                        Performance (s)
                        <MetricHelp
                          label="Performance"
                          text={performanceHelp}
                        />
                      </div>
                    </foreignObject>
                    <text
                      x={viewBox.x + viewBox.width}
                      y={directionY}
                      textAnchor="end"
                    >
                      Slower →
                    </text>
                  </g>
                );
              },
            }}
          />
          <YAxis
            orientation="left"
            type="number"
            dataKey="plotY"
            scale="linear"
            domain={accuracyDomain}
            allowDataOverflow
            ticks={[63, 65, 70, 75, 80, 85, 90, 95, 100]}
            interval="preserveStartEnd"
            tick={{ fill: '#748195', fontSize: 11 }}
            tickLine={false}
            axisLine={false}
            tickMargin={8}
            width={scatterYAxisWidth}
            label={{
              content: ({ viewBox }: LabelProps) => {
                if (!viewBox || !('x' in viewBox)) return null;
                const centerY = viewBox.y + viewBox.height / 2;
                return (
                  <foreignObject
                    x={-viewBox.height / 2}
                    y={-10}
                    width={viewBox.height}
                    height={20}
                    transform={`translate(${viewBox.x + 10} ${centerY}) rotate(-90)`}
                    overflow="visible"
                  >
                    <div className="accuracy-axis-title">
                      Accuracy (%)
                      <MetricHelp
                        label="Accuracy"
                        includeAverageNote={false}
                        text={
                          <span>
                            Accuracy is the percentage of test cases the model
                            answers correctly. Cases without a recorded result
                            are excluded. It reflects how reliably the model
                            locates the target UI element or determines that no
                            matching element is present.
                          </span>
                        }
                      />
                    </div>
                  </foreignObject>
                );
              },
            }}
          />
          {references.map(({ axis, value, label }) => (
            <ReferenceLine
              key={axis}
              x={axis === 'x' ? value : undefined}
              y={axis === 'y' ? value : undefined}
              zIndex={560}
              stroke="#64748b"
              strokeDasharray="6 4"
              strokeWidth={1}
              label={{
                value: label,
                fill: '#334155',
                fontSize: 11,
                ...(axis === 'x'
                  ? {
                      className: 'performance-reference-label',
                      position: 'top',
                      offset: 9,
                    }
                  : {
                      className: 'accuracy-reference-label',
                      position: 'right',
                      offset: margin.right / 2,
                      angle: -90,
                      textAnchor: 'middle',
                      pointerEvents: 'none',
                    }),
              }}
            />
          ))}
          <ModelScatterLayer
            points={points}
            container={scatterContainer}
            firstTestcase={firstTestcase}
            onOpenTestcase={onOpenTestcase}
            LinkComponent={LinkComponent}
          />
        </ScatterChart>
      </ResponsiveContainer>
      {!points.length && (
        <p className="performance-hidden-message">
          No model has both performance and accuracy data.
        </p>
      )}
    </div>
  );
}
