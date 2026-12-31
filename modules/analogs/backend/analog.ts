// 以史为鉴的算法：拿最近 N 个交易日的「逐日涨跌」当模板，在历史里找出每一天方向一致、且每日涨跌幅都在
// 容差（tolerance，绝对百分点）以内的区间，统计这些区间之后 H 个交易日收涨的比例，并与全历史同口径的
// 无条件基准并列给出。
// 「走势」= 每日相对前一交易日的涨跌（方向 + 幅度）：方向必须逐日一一对应，幅度可以差一点点但不能太多；
// 不是整段形状相近。展示用的区间再按每日涨跌幅的相似度（皮尔逊相关系数）从高到低挑前若干段，
// 两两至少间隔 window+horizon 个交易日，避免同一段行情重复计数。
// 另有固定规则口径：不比对当前形态，直接把「连续 streak 日同向（连跌 / 连涨）、整段累计幅度可限定」这套条件
// 套进全部历史，统计符合区间其后 H 日的收涨比例（见 ruleResult / ruleScreen / ruleChartSegments）。
// 纯数学：只用收盘价，不涉及模型、新闻或基本面。结果只是历史样本的描述性统计，不是对未来涨跌的预测。
// chartSegments 另外把每个区间（含前后文）的日线切片出来，供页面画 K 线。

export interface Bar {
  date: string;
  close: number;
  /** 开高低：来源带得上的就带上，用来画 K 线；缺了就只有收盘价。 */
  open?: number;
  high?: number;
  low?: number;
}

/** 一个标的算「有效」所需的最少相似区间样本数：样本太少的比例不可外推，筛选与回测都用这个下限。 */
export const MIN_MATCHES = 3;

/** 一个历史匹配区间。 */
export interface Match {
  /** 区间最后一个交易日（YYYY-MM-DD），也是「从这一天起往后看 H 日」的起点。 */
  date: string;
  /** 区间第一个交易日。 */
  start: string;
  /** 与当前走势每日涨跌幅的相似度（皮尔逊相关系数，-1..1）；越高越像。 */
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
  /** 画图上展示的最多区间数。 */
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
  /** 逐日方向与当前窗口一致的全部历史区间数（matched 的样本量）。 */
  matchedCount: number;
  /** 匹配到的历史区间，按相似度从高到低，用于画图与列表。 */
  matches: Match[];
  /** 全部匹配区间的后续表现。 */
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

/** closes[start..end] 的逐日涨跌方向：+1 收涨、0 收平、-1 收跌，共 end-start 个。 */
function moves(closes: readonly number[], start: number, end: number): number[] {
  const out: number[] = [];
  for (let i = start + 1; i <= end; i++) {
    const diff = closes[i]! - closes[i - 1]!;
    out.push(diff > 0 ? 1 : diff < 0 ? -1 : 0);
  }
  return out;
}

/** closes[start..end] 的逐日涨跌幅（小数），与 moves 同长。 */
function returns(closes: readonly number[], start: number, end: number): number[] {
  const out: number[] = [];
  for (let i = start + 1; i <= end; i++) out.push(closes[i]! / closes[i - 1]! - 1);
  return out;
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
 * 以史为鉴。模板是最近 window+1 个收盘价所体现的 window 个「逐日涨跌」；候选项是历史上同样长度、
 * 每一天方向都相同、且每日涨跌幅之差不超过 tolerance（绝对小数，如 0.01 = 1 个百分点）、之后还有 horizon
 * 个交易日、整体落在当前窗口之前的窗口。matched 统计全部这样的窗口；matches 只挑相似度最高的前 top 段
 * （彼此至少间隔 window+horizon）给页面画图。
 * 历史太短（连一个完整候选都放不下）、当前窗口完全没有波动、或没有任何符合条件的窗口时返回 null。
 */
export function analyze(bars: readonly Bar[], window: number, horizon: number, top: number, tolerance: number): AnalogResult | null {
  const m = bars.length;
  // 至少要有两个完整候选落在当前窗口之前：窗口 window+1 点，之后还有 horizon 日。
  if (m < 2 * window + horizon + 2) return null;
  const last = m - 1;
  const closes = bars.map((bar) => bar.close);
  const templateStart = last - window;
  if (!(closes[last]! > 0) || !(closes[templateStart]! > 0)) return null;
  const templateMoves = moves(closes, templateStart, last);
  // 整段毫无波动（每天都收平）时没有「走势」可比。
  if (templateMoves.every((value) => value === 0)) return null;
  const templateReturns = returns(closes, templateStart, last);

  const candidates: Array<{ at: number; match: Match }> = [];
  const maxEnd = last - window - horizon;
  for (let s = window; s <= maxEnd; s++) {
    // 方向必须逐日一致，幅度再逐个比：两者都通过才算相似。
    const segmentMoves = moves(closes, s - window, s);
    if (!segmentMoves.every((value, k) => value === templateMoves[k])) continue;
    const segmentReturns = returns(closes, s - window, s);
    if (!segmentReturns.every((value, k) => Math.abs(value - templateReturns[k]!) <= tolerance)) continue;
    const correlation = pearson(templateReturns, segmentReturns) ?? 0;
    const forward = closes[s + horizon]! / closes[s]! - 1;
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

  // 全历史无条件基准：每个能看满 H 日的交易日都是一个样本。
  const baselineForward: number[] = [];
  for (let s = window; s + horizon <= last; s++) {
    baselineForward.push(closes[s + horizon]! / closes[s]! - 1);
  }

  const matched = summarize(candidates.map((candidate) => candidate.match.forward));
  const baseline = summarize(baselineForward);
  if (!matched || !baseline) return null;

  return {
    window, horizon, top,
    asOf: bars[last]!.date,
    windowStart: bars[templateStart]!.date,
    current: closes[last]! / closes[templateStart]! - 1,
    historyStart: bars[0]!.date,
    historyDays: m,
    matchedCount: candidates.length,
    matches: picked.map((candidate) => candidate.match),
    matched,
    baseline,
  };
}

/** 筛选合格的一只标的：当前窗口口径下的相似区间统计。 */
export interface Screen {
  asOf: string;
  windowStart: string;
  /** 当前窗口自身的涨跌幅（小数）。 */
  current: number;
  /** 逐日方向一致的全部历史窗口数（matched 的样本量）。 */
  matchedCount: number;
  matched: Outcome;
  baseline: Outcome;
}

/**
 * 筛选：按当前窗口口径算相似区间后市上涨比例，相似区间样本数不少于 MIN_MATCHES、且比例 ≥ threshold 才算合格，
 * 否则返回 null。与 analyze 同一套口径（方向一致 + 涨跌幅在容差内 + 同一 H 日），只是不挑展示段。
 */
export function screen(bars: readonly Bar[], window: number, horizon: number, threshold: number, tolerance: number): Screen | null {
  const result = analyze(bars, window, horizon, 1, tolerance);
  if (!result || result.matchedCount < MIN_MATCHES || result.matched.upProbability < threshold) return null;
  return {
    asOf: result.asOf,
    windowStart: result.windowStart,
    current: result.current,
    matchedCount: result.matchedCount,
    matched: result.matched,
    baseline: result.baseline,
  };
}

/** 回测的一天：当天以给定参数入选的次数、其中随后 H 日上涨的次数、以及入选者的累计 H 日涨跌幅之和。 */
export interface BacktestPoint {
  date: string;
  picks: number;
  hits: number;
  sumForward: number;
  /** 入选时用到的历史相似区间上涨比例（样本内，即筛选当时看到的比例，恒 ≥ threshold）。 */
  matchedRate: number;
}

/**
 * 逐日滚动回测一只标的：对历史上每个交易日 D，用「D 当天为止」的历史（方向一致、涨跌幅在容差内、窗口结束日
 * 不晚于 D-window-horizon 的窗口）算出相似区间后市上涨比例，相似区间样本数不少于 MIN_MATCHES、比例 ≥ threshold
 * 就算当天入选；再看它随后 H 个交易日是否收涨。与 analyze 用的是同一套候选口径（窗口的未来 H 日不与当前窗口
 * 重叠），所以筛选与回测结果自洽。按方向把已实现窗口分桶（方向相同的才可能相似），桶内再逐个比幅度，避免每天全量重扫。
 * 只对「入选」的交易日产出记录。历史不足时返回空数组。
 */
export function backtest(bars: readonly Bar[], window: number, horizon: number, threshold: number, tolerance: number): BacktestPoint[] {
  const length = bars.length;
  const closes = bars.map((bar) => bar.close);
  const points: BacktestPoint[] = [];
  if (length < 2 * window + horizon + 2) return points;
  const buckets = new Map<string, Array<{ returns: number[]; up: boolean }>>();
  const keyAt = (i: number) => moves(closes, i - window, i).join(",");
  // 每前进一步，把「窗口结束日为 D-window-horizon」的那段纳入已实现样本（它的未来 H 日已全部落在 D 之前）。
  const realize = (i: number) => {
    if (i < window || i + horizon > length - 1) return;
    const entry = { returns: returns(closes, i - window, i), up: closes[i + horizon]! > closes[i]! };
    const list = buckets.get(keyAt(i));
    if (list) list.push(entry);
    else buckets.set(keyAt(i), [entry]);
  };
  // 起步至少隔出与 analyze 相同的最短历史（2*window+horizon+1）；真正入选还要桶内已实现样本 ≥ MIN_MATCHES。
  for (let d = 2 * window + horizon + 1; d + horizon <= length - 1; d++) {
    realize(d - window - horizon);
    const list = buckets.get(keyAt(d));
    if (!list) continue;
    // 桶内窗口方向都与模板一致，这里只比每日幅度是否都在容差内。
    const template = returns(closes, d - window, d);
    let total = 0, up = 0;
    for (const entry of list) {
      if (!entry.returns.every((value, k) => Math.abs(value - template[k]!) <= tolerance)) continue;
      total += 1;
      if (entry.up) up += 1;
    }
    if (total < MIN_MATCHES || up / total < threshold) continue;
    const forward = closes[d + horizon]! / closes[d]! - 1;
    points.push({ date: bars[d]!.date, picks: 1, hits: forward > 0 ? 1 : 0, sumForward: forward, matchedRate: up / total });
  }
  return points;
}

/**
 * 一只标的的全历史无条件基准：能看满 H 个交易日的交易日里，之后 H 日收涨的比例。
 * 与 analyze 的 baseline 同一口径，用来判断入选标的的命中率是否真的高出常态（样本外对照）。历史不足时返回 null。
 */
export function baselineUpRate(bars: readonly Bar[], window: number, horizon: number): number | null {
  const last = bars.length - 1;
  if (bars.length < window + horizon + 1) return null;
  let up = 0;
  let count = 0;
  for (let s = window; s + horizon <= last; s++) {
    count += 1;
    if (bars[s + horizon]!.close > bars[s]!.close) up += 1;
  }
  return count ? up / count : null;
}

/** 画图用的一根日线：蜡烛图要求开高低收齐全。 */
export interface ChartBar {
  date: string;
  close: number;
  open: number;
  high: number;
  low: number;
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
  /** 与当前走势的相似度；当前窗口没有。 */
  correlation: number | null;
  /** 这段区间的日线（含窗口前后的上下文）。 */
  bars: ChartBar[];
}

export interface AnalogChart {
  /** 当前窗口那一段。 */
  current: ChartSegment;
  /** 各相似区间，与 result.matches 同序。 */
  matches: ChartSegment[];
}

/**
 * 把每个区间（当前窗口 + 各相似区间）的日线切片出来给页面画蜡烛图：窗口前后各留 context 个交易日当上下文，
 * 历史区间一直画到之后 H 日再往后 context 个交易日，好把「相似的样子 + 后来的走法」放在一张图里。
 * 只有收盘价的来源（美股指数）用收盘价补出开高低，统一画成蜡烛图。
 */
export function chartSegments(bars: readonly Bar[], result: AnalogResult, context: number): AnalogChart {
  const at = new Map(bars.map((bar, i) => [bar.date, i]));
  const lastIndex = bars.length - 1;
  const copy = (bar: Bar): ChartBar => ({
    date: bar.date,
    close: bar.close,
    open: bar.open ?? bar.close,
    high: bar.high ?? bar.close,
    low: bar.low ?? bar.close,
  });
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

  return { current, matches };
}

/** 一条固定规则：连续 streak 个交易日同向，可选要求整段累计幅度接近 move（百分点）。 */
export interface StreakRule {
  /** 连续交易日数。 */
  streak: number;
  /** 方向：down 连跌、up 连涨。 */
  direction: "down" | "up";
  /** 目标累计幅度（百分点，正数）；null 表示不限幅度。连跌对应 -move%，连涨对应 +move%。 */
  move: number | null;
  /** 幅度容差（百分点）；move 为 null 时不生效。 */
  moveTolerance: number;
}

/** 一段符合固定规则的区间。 */
export interface RuleMatch {
  /** 区间最后一个交易日，也是「从这一天起往后看 H 日」的起点。 */
  date: string;
  /** 区间第一个交易日。 */
  start: string;
  /** 整段累计涨跌幅（小数，带符号）。 */
  change: number;
  /** 区间之后 H 个交易日的累计涨跌幅（小数）。 */
  forward: number;
}

/** 一条固定规则在一只标的上的历史统计。 */
export interface RuleResult {
  streak: number;
  direction: "down" | "up";
  move: number | null;
  moveTolerance: number;
  horizon: number;
  /** 可回溯历史的最后一天。 */
  asOf: string;
  /** 可回溯历史的第一天。 */
  historyStart: string;
  /** 历史交易日数。 */
  historyDays: number;
  /** 符合规则的区间总数（matched 的样本量）。 */
  matchedCount: number;
  /** 展示 / 画图用的区间，从近到远取不重叠的前 top 段。 */
  matches: RuleMatch[];
  /** 全部符合区间的后续表现。 */
  matched: Outcome;
  /** 全历史无条件的后续表现（同一 H 日口径）。 */
  baseline: Outcome;
}

/**
 * 固定规则：把「连续 streak 个交易日同向（连跌 / 连涨）、且整段累计幅度接近 move（在容差内，可关）」套到一只
 * 标的的全部历史上，统计每个符合区间之后 H 个交易日收涨的比例，并与全历史同口径的无条件基准对照。
 * 与 analyze 同口径：区间之后必须还能看满 H 日，展示段按时间从近到远挑、彼此至少间隔 streak + horizon；
 * 一个符合的区间都没有时返回 null。滑窗口径下，一段更长的同向行情里每个满足条件的窗口都各算一段。
 */
export function ruleResult(bars: readonly Bar[], rule: StreakRule, horizon: number, top: number): RuleResult | null {
  const m = bars.length;
  const last = m - 1;
  // 至少要放得下一个区间，之后还要能看满 H 日。
  if (m < rule.streak + horizon + 1) return null;
  const closes = bars.map((bar) => bar.close);
  const target = rule.move === null ? null : ((rule.direction === "down" ? -1 : 1) * rule.move) / 100;
  const tol = rule.moveTolerance / 100;
  const found: Array<{ at: number; match: RuleMatch }> = [];
  for (let s = rule.streak; s + horizon <= last; s++) {
    const start = s - rule.streak;
    // 连续 streak 个交易日必须都同向。
    let streakOk = true;
    for (let i = start + 1; i <= s; i++) {
      const diff = closes[i]! - closes[i - 1]!;
      if (rule.direction === "down" ? !(diff < 0) : !(diff > 0)) { streakOk = false; break; }
    }
    if (!streakOk) continue;
    const change = closes[s]! / closes[start]! - 1;
    // 设了幅度就要求整段涨跌幅接近目标（在容差内）。
    if (target !== null && Math.abs(change - target) > tol) continue;
    found.push({ at: s, match: { date: bars[s]!.date, start: bars[start]!.date, change, forward: closes[s + horizon]! / closes[s]! - 1 } });
  }
  if (!found.length) return null;

  // 展示段从最近往早挑，彼此至少隔开 streak + horizon，避免同一段行情重复展示。
  const gap = rule.streak + horizon;
  const picked: Array<{ at: number; match: RuleMatch }> = [];
  for (let i = found.length - 1; i >= 0 && picked.length < top; i--) {
    const candidate = found[i]!;
    if (picked.every((other) => Math.abs(other.at - candidate.at) >= gap)) picked.push(candidate);
  }

  // 全历史无条件基准：每个能看满 H 日的交易日都是一个样本。
  const baselineForward: number[] = [];
  for (let s = 0; s + horizon <= last; s++) baselineForward.push(closes[s + horizon]! / closes[s]! - 1);

  const matched = summarize(found.map((entry) => entry.match.forward));
  const baseline = summarize(baselineForward);
  if (!matched || !baseline) return null;

  return {
    streak: rule.streak,
    direction: rule.direction,
    move: rule.move,
    moveTolerance: rule.moveTolerance,
    horizon,
    asOf: bars[last]!.date,
    historyStart: bars[0]!.date,
    historyDays: m,
    matchedCount: found.length,
    matches: picked.map((entry) => entry.match),
    matched,
    baseline,
  };
}

/** 筛选合格的一只标的：规则口径下符合区间的统计。 */
export interface RuleScreen {
  asOf: string;
  /** 符合规则的区间数（matched 的样本量）。 */
  matchedCount: number;
  matched: Outcome;
  baseline: Outcome;
}

/**
 * 规则筛选：符合规则的区间样本不少于 minMatches（样本太少的比例不可外推）、且后市上涨比例 ≥ threshold
 * （小数，0..1，缺省 0 表示不筛）才算有效标的，否则返回 null。与 ruleResult 同一套口径，只是不挑展示段。
 */
export function ruleScreen(bars: readonly Bar[], rule: StreakRule, horizon: number, minMatches: number, threshold = 0): RuleScreen | null {
  const result = ruleResult(bars, rule, horizon, 0);
  if (!result || result.matchedCount < minMatches || result.matched.upProbability < threshold) return null;
  return { asOf: result.asOf, matchedCount: result.matchedCount, matched: result.matched, baseline: result.baseline };
}

/**
 * 一只标的当下（最新交易日为止）与目标规则的匹配程度：最近 streak 个交易日的每日方向、
 * 末尾连续同向的交易日数，以及最近 streak 个交易日的累计涨跌幅。
 * 历史统计回答「这条规则以前管不管用」，这里回答「眼下这只标的离这条规则还有多远」。
 */
export interface RuleApproach {
  /** 最新交易日。 */
  asOf: string;
  /** 最近 streak 个交易日的每日方向：1 涨、-1 跌、0 平，从早到晚。 */
  recent: number[];
  /** 末尾连续同向（规则方向）的交易日数，最多计到 streak。 */
  trailing: number;
  /** 最近 streak 个交易日的累计涨跌幅（小数）。 */
  change: number;
  /** 当下是否已满足整条规则：方向凑齐 streak 日，设了幅度时累计涨跌幅也在容差内。 */
  matched: boolean;
}

/** 每日方向：涨 1、跌 -1、平 0（规则要求严格同向，平不算同向）。 */
function dailyDirection(diff: number): number {
  return diff > 0 ? 1 : diff < 0 ? -1 : 0;
}

/** 当下与规则的匹配程度；日线不足 streak + 1 天时返回 null。 */
export function ruleApproach(bars: readonly Bar[], rule: StreakRule): RuleApproach | null {
  const last = bars.length - 1;
  if (last < rule.streak) return null;
  const closes = bars.map((bar) => bar.close);
  // 最近 streak 日的方向，同时数出末尾连续同向的天数（遇到反向就归零，天然不超过 streak）。
  const want = rule.direction === "down" ? -1 : 1;
  const recent: number[] = [];
  let trailing = 0;
  for (let i = last - rule.streak + 1; i <= last; i++) {
    const dir = dailyDirection(closes[i]! - closes[i - 1]!);
    recent.push(dir);
    trailing = dir === want ? trailing + 1 : 0;
  }
  const change = closes[last]! / closes[last - rule.streak]! - 1;
  const target = rule.move === null ? null : ((rule.direction === "down" ? -1 : 1) * rule.move) / 100;
  const matched = trailing >= rule.streak && (target === null || Math.abs(change - target) <= rule.moveTolerance / 100);
  return { asOf: bars[last]!.date, recent, trailing, change, matched };
}

/** 一组达标标的的参照：样本数，以及「符合后上涨概率」与「无条件基准」的中位数（小数，0..1）。 */
export interface RuleReference {
  /** 样本下限达标、尚未按上涨概率阈值筛过的标的数。 */
  count: number;
  /** 这些标的「符合后上涨概率」的中位数。 */
  upProbability: number;
  /** 这些标的「无条件基准」的中位数。 */
  baseline: number;
}

/** 样本的中位数；偶数个取中间两个的平均。 */
function middle(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * 参照口径：用中位数而不是均值，避免个别极端标的把参照带偏。返回 null 表示一组样本都没有。
 * 页面用它说明「这条规则下的历史胜率大概在什么水平」，好让读者知道该把上涨概率阈值设到哪里。
 */
export function ruleReference(hits: readonly RuleScreen[]): RuleReference | null {
  if (hits.length === 0) return null;
  return {
    count: hits.length,
    upProbability: middle(hits.map((hit) => hit.matched.upProbability)),
    baseline: middle(hits.map((hit) => hit.baseline.upProbability)),
  };
}

/** 规则命中的各历史区间的日线切片，与 result.matches 同序。 */
export interface RuleChart {
  matches: ChartSegment[];
}

/**
 * 把规则命中的每个历史区间的日线切片出来给页面画蜡烛图：窗口前后各留 context 个交易日当上下文，
 * 历史区间一直画到之后 H 日再往后 context 个交易日。与 chartSegments 的历史段同一口径。
 */
export function ruleChartSegments(bars: readonly Bar[], result: RuleResult, context: number): RuleChart {
  const at = new Map(bars.map((bar, i) => [bar.date, i]));
  const lastIndex = bars.length - 1;
  const copy = (bar: Bar): ChartBar => ({
    date: bar.date,
    close: bar.close,
    open: bar.open ?? bar.close,
    high: bar.high ?? bar.close,
    low: bar.low ?? bar.close,
  });
  const slice = (from: number, to: number): ChartBar[] =>
    bars.slice(Math.max(0, from), Math.min(lastIndex, to) + 1).map(copy);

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
      correlation: null,
      bars: slice(start - context, Math.min(lastIndex, forwardIndex + context)),
    };
  });

  return { matches };
}
