// 以史为鉴的算法：拿最近 N 个交易日的收盘走势当模板，在历史里找出同样 N 日走势最像的若干区间，
// 统计这些区间之后 H 个交易日里收涨的比例，并与全历史同口径的无条件基准并列给出。
// 纯数学：只用收盘价，不涉及模型、新闻或基本面；相似度用皮尔逊相关系数——看的是走势形状（涨跌节奏），
// 与绝对价位和幅度无关。结果只是历史样本的描述性统计，不是对未来涨跌的预测。
// chartSegments 另外把每个区间（含前后文）的日线切片出来，供页面画 K 线。

export interface Bar {
  date: string;
  close: number;
  /** 开高低：来源带得上的就带上，用来画 K 线；缺了就只有收盘价。 */
  open?: number;
  high?: number;
  low?: number;
}

/** 一个历史匹配区间。 */
export interface Match {
  /** 区间最后一个交易日（YYYY-MM-DD），也是「从这一天起往后看 H 日」的起点。 */
  date: string;
  /** 区间第一个交易日。 */
  start: string;
  /** 与当前走势的皮尔逊相关系数（-1..1）。 */
  correlation: number;
  /** 区间之后 H 个交易日的累计涨跌幅（小数）。 */
  forward: number;
}

/** 一组样本的后续表现统计。 */
export interface Outcome {
  /** 样本数。 */
  count: number;
  /** 之后 H 日收涨的样本数。 */
  up: number;
  /** 收涨占比（0..1）。 */
  upProbability: number;
  /** 平均 H 日累计涨跌幅（小数）。 */
  mean: number;
  /** 中位数 H 日累计涨跌幅（小数）。 */
  median: number;
}

export interface AnalogResult {
  /** 模板窗口长度（交易日）。 */
  window: number;
  /** 之后观察的交易日数。 */
  horizon: number;
  /** 取最像的前几个区间。 */
  top: number;
  /** 当前窗口的最后一天。 */
  asOf: string;
  /** 当前窗口的第一天。 */
  windowStart: string;
  /** 当前窗口自身的涨跌幅（小数）。 */
  current: number;
  /** 可回溯历史的第一天。 */
  historyStart: string;
  /** 历史交易日数。 */
  historyDays: number;
  /** 匹配到的历史区间，按相关系数从高到低。 */
  matches: Match[];
  /** 匹配区间的后续表现。 */
  matched: Outcome;
  /** 全历史无条件的后续表现（同一 H 日口径）。 */
  baseline: Outcome;
}

/** 两条等长序列的皮尔逊相关系数；任一条没有波动时返回 null。 */
export function pearson(xs: readonly number[], ys: readonly number[]): number | null {
  const n = xs.length;
  let mx = 0, my = 0;
  for (let i = 0; i < n; i++) { mx += xs[i]!; my += ys[i]!; }
  mx /= n; my /= n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i]! - mx, dy = ys[i]! - my;
    sxy += dx * dy; sxx += dx * dx; syy += dy * dy;
  }
  if (sxx <= 0 || syy <= 0) return null;
  return sxy / Math.sqrt(sxx * syy);
}

/** 一组后续涨跌幅的统计；没有样本时是 null。 */
function summarize(forward: readonly number[]): Outcome | null {
  if (!forward.length) return null;
  const sorted = [...forward].sort((a, b) => a - b);
  const up = sorted.filter((value) => value > 0).length;
  const mid = sorted.length >> 1;
  return {
    count: sorted.length,
    up,
    upProbability: up / sorted.length,
    mean: sorted.reduce((sum, value) => sum + value, 0) / sorted.length,
    median: sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2,
  };
}

/**
 * 以史为鉴。模板是最近 window+1 个收盘价；候选区间是历史上同样长度、且之后还有 horizon 个交易日的窗口，
 * 整体落在当前窗口之前（未来 horizon 日不与当前窗口重叠）。按相关系数从高到低贪心挑出前 top 个，
 * 两两至少间隔 window+horizon 个交易日，避免把同一段行情重复计数。
 * 历史太短（连一个完整候选都放不下）或当前窗口完全没有波动时返回 null。
 */
export function analyze(bars: readonly Bar[], window: number, horizon: number, top: number): AnalogResult | null {
  const m = bars.length;
  // 至少要有两个完整候选落在当前窗口之前：窗口 window+1 点，之后还有 horizon 日。
  if (m < 2 * window + horizon + 2) return null;
  const last = m - 1;
  const template = bars.slice(last - window, last + 1).map((bar) => bar.close);
  if (template.some((value) => !(value > 0))) return null;

  const candidates: Array<{ at: number; match: Match }> = [];
  const maxEnd = last - window - horizon;
  for (let s = window; s <= maxEnd; s++) {
    const segment = bars.slice(s - window, s + 1).map((bar) => bar.close);
    const correlation = pearson(template, segment);
    if (correlation === null) continue;
    const forward = bars[s + horizon]!.close / bars[s]!.close - 1;
    candidates.push({ at: s, match: { date: bars[s]!.date, start: bars[s - window]!.date, correlation, forward } });
  }
  if (!candidates.length) return null;

  candidates.sort((a, b) => b.match.correlation - a.match.correlation || a.at - b.at);
  const gap = window + horizon;
  const picked: typeof candidates = [];
  for (const candidate of candidates) {
    if (picked.length >= top) break;
    if (picked.every((other) => Math.abs(other.at - candidate.at) >= gap)) picked.push(candidate);
  }
  const matches = picked.map((candidate) => candidate.match);

  // 全历史无条件基准：每个能看满 H 日的交易日都是一个样本。
  const baselineForward: number[] = [];
  for (let s = window; s + horizon <= m - 1; s++) {
    baselineForward.push(bars[s + horizon]!.close / bars[s]!.close - 1);
  }

  const matched = summarize(matches.map((match) => match.forward));
  const baseline = summarize(baselineForward);
  if (!matched || !baseline) return null;

  return {
    window, horizon, top,
    asOf: bars[last]!.date,
    windowStart: bars[last - window]!.date,
    current: bars[last]!.close / bars[last - window]!.close - 1,
    historyStart: bars[0]!.date,
    historyDays: m,
    matches,
    matched,
    baseline,
  };
}

/** 画图用的一根日线：有开高低画蜡烛，没有就画线。 */
export interface ChartBar {
  date: string;
  close: number;
  open?: number;
  high?: number;
  low?: number;
}

/** 一段用于画图的区间：窗口（要对齐的历史段）+ 之后的 H 日 + 前后文。 */
export interface ChartSegment {
  /** 选择器上的标签。 */
  label: string;
  /** 相似窗口的第一天 / 最后一天。 */
  windowStart: string;
  windowEnd: string;
  /** 窗口之后 H 日的最后一天；当前窗口没有这一截。 */
  forwardEnd: string | null;
  /** 窗口之后 H 日的涨跌幅（小数）；当前窗口没有。 */
  forward: number | null;
  /** 与当前走势的相关系数；当前窗口没有。 */
  correlation: number | null;
  /** 这段区间的日线（含窗口前后的上下文）。 */
  bars: ChartBar[];
}

export interface AnalogChart {
  /** 日线带开高低就画蜡烛，否则画线（美股指数只有收盘价）。 */
  candle: boolean;
  /** 当前窗口那一段。 */
  current: ChartSegment;
  /** 各相似区间，与 result.matches 同序。 */
  matches: ChartSegment[];
}

/**
 * 把每个区间（当前窗口 + 各相似区间）的日线切片出来给页面画 K 线：窗口前后各留 context 个交易日当上下文，
 * 历史区间一直画到之后 H 日再往后 context 个交易日，好把「相似的样子 + 后来的走法」放在一张图里。
 */
export function chartSegments(bars: readonly Bar[], result: AnalogResult, context: number): AnalogChart {
  const at = new Map(bars.map((bar, i) => [bar.date, i]));
  const lastIndex = bars.length - 1;
  const copy = (bar: Bar): ChartBar => ({ date: bar.date, close: bar.close, open: bar.open, high: bar.high, low: bar.low });
  const slice = (from: number, to: number): ChartBar[] =>
    bars.slice(Math.max(0, from), Math.min(lastIndex, to) + 1).map(copy);

  const currentIndex = at.get(result.windowStart);
  const current: ChartSegment = {
    label: "当前走势",
    windowStart: result.windowStart,
    windowEnd: result.asOf,
    forwardEnd: null,
    forward: null,
    correlation: null,
    bars: currentIndex === undefined ? [] : slice(currentIndex - context, lastIndex),
  };

  const matches = result.matches.map((match): ChartSegment => {
    const start = at.get(match.start) ?? 0;
    const end = at.get(match.date) ?? start;
    const forwardIndex = end + result.horizon;
    return {
      label: match.date,
      windowStart: match.start,
      windowEnd: match.date,
      forwardEnd: forwardIndex <= lastIndex ? bars[forwardIndex]!.date : null,
      forward: match.forward,
      correlation: match.correlation,
      bars: slice(start - context, Math.min(lastIndex, forwardIndex + context)),
    };
  });

  const candle = bars.length > 0 && bars.every((bar) => bar.open !== undefined && bar.high !== undefined && bar.low !== undefined);
  return { candle, current, matches };
}
