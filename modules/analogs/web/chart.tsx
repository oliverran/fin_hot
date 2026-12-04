// 以史为鉴的 K 线图（浏览器侧）：把一段区间的日线画成蜡烛（取不到开高低就画收盘线），
// 高亮其中「与当前走势相似的窗口」，历史区间再把窗口之后 H 日那一截另标出来。
// 颜色取自页面的语义变量，明暗切换与容器宽度变化都跟着变；服务端不下载 echarts。
import { useEffect, useRef } from "react";
import type { EChartsOption } from "echarts";
import { watchAppearance } from "@aihot/web/lib/local-state";

const loadEcharts = () => import("echarts");
type Echarts = typeof import("echarts");
type Chart = ReturnType<Echarts["init"]>;

export interface ChartBar { date: string; close: number; open?: number; high?: number; low?: number }

/** 一段要画的区间：窗口（高亮）+ 之后 H 日（历史区间才有）。 */
export interface ChartSegment {
  label: string;
  windowStart: string;
  windowEnd: string;
  forwardEnd: string | null;
  forward: number | null;
  correlation: number | null;
  bars: ChartBar[];
}

const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

/** 图表颜色：读页面上的语义变量（`:root` 与 `[data-theme="dark"]` 各有一套），读不到就用亮色兜底。 */
function theme() {
  const read = (name: string, fallback: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
  return {
    ink: read("--ink", "#202a30"),
    text: read("--ink-3", "#59656b"),
    grid: read("--line", "#dfe4e1"),
    up: read("--hot", "#b3402a"),
    down: read("--ok", "#2f7d5c"),
    accent: read("--accent", "#176b75"),
    surface: read("--surface", "rgba(255,255,255,.94)"),
  };
}

type Theme = ReturnType<typeof theme>;

/** 蜡烛 / 收盘线 + 高亮窗口与之后 H 日的阴影。按 JSON 逐段拼装，交给 echarts 的类型收口在下面。 */
function option(segment: ChartSegment, candle: boolean, theme: Theme): Record<string, unknown> {
  const dates = segment.bars.map((bar) => bar.date);
  const areas: Array<Array<Record<string, unknown>>> = [[
    {
      name: "相似窗口",
      itemStyle: { color: theme.accent, opacity: 0.12 },
      label: { show: true, position: "insideTop", color: theme.accent, fontFamily: MONO, fontSize: 10, formatter: "相似窗口" },
      xAxis: segment.windowStart,
    },
    { xAxis: segment.windowEnd },
  ]];
  if (segment.forwardEnd) {
    areas.push([
      {
        name: "之后 N 日",
        itemStyle: { color: theme.up, opacity: 0.1 },
        label: { show: true, position: "insideTop", color: theme.up, fontFamily: MONO, fontSize: 10, formatter: "之后" },
        xAxis: segment.windowEnd,
      },
      { xAxis: segment.forwardEnd },
    ]);
  }

  // 默认视野框住高亮窗口：前留一点上下文，历史区间一直含到之后 H 日。
  const first = dates.indexOf(segment.windowStart);
  const last = dates.indexOf(segment.forwardEnd ?? segment.windowEnd);
  const zoom = {
    startValue: first < 0 ? 0 : Math.max(0, first - 5),
    endValue: last < 0 ? Math.min(dates.length - 1, 60) : Math.min(dates.length - 1, last + 5),
  };

  const series = candle
    ? [{
      name: segment.label,
      type: "candlestick",
      // ECharts 的蜡烛顺序是「开、收、低、高」。
      data: segment.bars.map((bar) => [bar.open, bar.close, bar.low, bar.high]),
      itemStyle: { color: theme.up, color0: theme.down, borderColor: theme.up, borderColor0: theme.down },
      markArea: { silent: true, data: areas },
    }]
    : [{
      name: segment.label,
      type: "line",
      data: segment.bars.map((bar) => bar.close),
      showSymbol: false,
      lineStyle: { width: 1.5, color: theme.ink },
      itemStyle: { color: theme.ink },
      markArea: { silent: true, data: areas },
    }];

  return {
    backgroundColor: "transparent",
    animation: false,
    tooltip: {
      trigger: "axis",
      backgroundColor: theme.surface,
      borderColor: theme.grid,
      textStyle: { color: theme.ink, fontFamily: MONO },
      axisPointer: { type: "cross", label: { backgroundColor: theme.ink } },
    },
    grid: { top: 16, left: 6, right: 6, bottom: 44, containLabel: true },
    xAxis: {
      type: "category",
      data: dates,
      axisLine: { lineStyle: { color: theme.grid } },
      axisTick: { show: false },
      axisLabel: { color: theme.text, fontFamily: MONO, formatter: (value: string) => value.slice(2, 10) },
    },
    yAxis: {
      type: "value",
      scale: true,
      splitLine: { show: true, lineStyle: { color: theme.grid, type: "dashed" } },
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: theme.text, fontFamily: MONO },
    },
    dataZoom: [
      { type: "inside", startValue: zoom.startValue, endValue: zoom.endValue },
      { type: "slider", height: 18, bottom: 6, borderColor: theme.grid, textStyle: { color: theme.text }, startValue: zoom.startValue, endValue: zoom.endValue },
    ],
    series,
  };
}

/** 画布：容器量好以后才画，容器尺寸变了就重画一次；主题切换也跟着重画。 */
export function AnalogChart({ segment, candle }: { segment: ChartSegment; candle: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let chart: Chart | null = null;
    let dropped = false;
    let frame = 0;
    const draw = () => chart?.setOption(option(segment, candle, theme()) as unknown as EChartsOption, true);
    void loadEcharts().then((echarts) => {
      if (dropped) return;
      chart = echarts.init(el);
      draw();
    });
    const observer = new ResizeObserver(() => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        chart?.resize();
      });
    });
    observer.observe(el);
    const unwatch = watchAppearance((change) => {
      if (change === "theme") draw();
    });
    return () => {
      dropped = true;
      observer.disconnect();
      unwatch();
      if (frame) cancelAnimationFrame(frame);
      chart?.dispose();
    };
  }, [segment, candle]);
  return <div ref={host} className="h-full w-full" />;
}
