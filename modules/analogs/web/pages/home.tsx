// 以史为鉴页：把某只标的最近 N 个交易日的「每日涨跌」当模板，在它自己的历史里找出每一天涨跌方向一致、
// 且每日涨跌幅都在容差内的区间，统计这些区间之后 H 个交易日收涨的比例，并把当前窗口与各历史区间画成对照图。
// 另外两个视图用同一套口径：筛选列出当前全部达标标的，回测逐日滚动看这套参数的准确率。
// 数据来自 /api/analogs*（纯价格计算，不涉及模型与资讯），打开这一页不触发任何模型调用。
// 结果只是历史样本的描述性统计，不是对未来涨跌的预测；样本量偏小时尤其不可外推。
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AnalogChart, type ChartSegment } from "../chart.tsx";
import { PhoneBar } from "@aihot/web/components/shell/PhoneBar";
import type { Screen } from "@aihot/web/components/shell/screens";
import { IconChevronDown, IconClose, IconSearch } from "@aihot/web/components/icons";
import { Kicker } from "@aihot/web/components/ui/Kicker";
import { PillTabs } from "@aihot/web/components/ui/Tabs";

export const handle: Screen = { name: "以史为鉴" };

const WINDOWS = [3, 5, 7] as const;
const HORIZONS = [1, 3] as const;
const MARKET = { cn: "A 股", us: "美股" } as const;
const KIND = { index: "指数", stock: "个股" } as const;
/** 回测/筛选默认阈值：相似区间后市上涨比例不低于多少。 */
const DEFAULT_PERCENT = 80;
/** 每日涨跌幅容差（百分点）：两段走势的每一天允许差这么多；越小越严格。默认 1。 */
const DEFAULT_TOLERANCE = 1;
/** 容差上限，与后端一致。 */
const MAX_TOLERANCE = 20;
/** 有效标的所需的最少相似区间样本数，与后端一致：样本太少的比例不可外推。 */
const MIN_MATCHES = 3;
/** 回测结果按日展示时最多渲染多少行（完整结果仍在汇总里）。 */
const BACKTEST_ROWS = 200;
/** 规则结果默认先列多少条，其余折在「显示全部」后面。 */
const RULE_PREVIEW = 20;
/** 「规则」页的示例规则，一键套用，降低首次上手的门槛。 */
const RULE_PRESETS: Array<{ label: string; direction: "down" | "up"; streak: number; move: number | null }> = [
  { label: "连跌 3 日", direction: "down", streak: 3, move: null },
  { label: "连涨 3 日", direction: "up", streak: 3, move: null },
  { label: "连跌 5 日、累计跌幅 ≈ 5%", direction: "down", streak: 5, move: 5 },
  { label: "连涨 7 日", direction: "up", streak: 7, move: null },
];

interface Instrument { code: string; name: string; market: "cn" | "us"; kind: "index" | "stock" }

/** 一个历史匹配区间：区间末日起往后看 H 日的表现。 */
interface Match {
  /** 区间最后一个交易日（也是往后看的起点）。 */
  date: string;
  /** 区间第一个交易日。 */
  start: string;
  /** 与当前走势每日涨跌幅的相似度（皮尔逊相关系数，-1..1）。 */
  correlation: number;
  /** 区间之后 H 个交易日的累计涨跌幅（小数）。 */
  forward: number;
}

/** 一组样本的后续表现。 */
interface Outcome { count: number; up: number; upProbability: number; mean: number; median: number }

interface AnalogResult {
  window: number;
  horizon: number;
  asOf: string;
  windowStart: string;
  /** 当前窗口的涨跌幅（小数）。 */
  current: number;
  historyStart: string;
  historyDays: number;
  /** 逐日方向与当前窗口一致的全部历史区间数。 */
  matchedCount: number;
  matches: Match[];
  matched: Outcome;
  baseline: Outcome;
}

/** 画图用的日线切片：当前窗口与各相似区间（与 result.matches 同序）。 */
interface AnalogChartData { current: ChartSegment; matches: ChartSegment[] }

interface AnalogResponse { instrument: Instrument; tolerance: number; result: AnalogResult | null; chart: AnalogChartData | null }

/** 筛选命中：某只标的按当前口径达标。 */
interface ScreenHit extends Instrument {
  asOf: string;
  windowStart: string;
  current: number;
  matchedCount: number;
  matched: Outcome;
  baseline: Outcome;
}

interface ScreenResponse { window: number; horizon: number; percent: number; tolerance: number; minMatches: number; count: number; results: ScreenHit[] }

/** 一只标的当下（最新交易日为止）与目标规则的匹配程度：最近 N 日方向、末尾连续同向天数与累计涨跌幅。 */
interface RuleApproach {
  asOf: string;
  /** 最近 N 个交易日的每日方向：1 涨、-1 跌、0 平，从早到晚。 */
  recent: number[];
  /** 末尾连续同向（规则方向）的交易日数，最多计到 N。 */
  trailing: number;
  /** 最近 N 个交易日的累计涨跌幅（小数）。 */
  change: number;
  /** 当下是否已满足整条规则（方向凑齐 N 日，设了幅度时也要在容差内）。 */
  matched: boolean;
}

/** 规则口径下一只标的的统计（列表用）。 */
interface RuleHit extends Instrument {
  asOf: string;
  matchedCount: number;
  matched: Outcome;
  baseline: Outcome;
  /** 当下离这条规则还有多远；日线太短时为 null。 */
  approach: RuleApproach | null;
}

/** 一组成交样本的参照：样本数，以及「符合后上涨概率」与「无条件基准」的中位数（小数，0..1）。 */
interface RuleReference {
  count: number;
  upProbability: number;
  baseline: number;
}

interface RuleListResponse {
  streak: number;
  direction: "down" | "up";
  /** 目标累计幅度（百分点）；null 表示不限。 */
  move: number | null;
  moveTolerance: number;
  horizon: number;
  /** 上涨比例阈值（百分数，0..100）；0 表示不筛。 */
  percent: number;
  minMatches: number;
  /** 样本下限达标、尚未按阈值筛过的标的的参照；一只都没有时为 null。 */
  reference: RuleReference | null;
  count: number;
  results: RuleHit[];
}

/** 规则命中的一段历史区间。 */
interface RuleMatch {
  date: string;
  start: string;
  /** 整段累计涨跌幅（小数，带符号）。 */
  change: number;
  forward: number;
}

interface RuleResult {
  streak: number;
  direction: "down" | "up";
  move: number | null;
  moveTolerance: number;
  horizon: number;
  asOf: string;
  historyStart: string;
  historyDays: number;
  matchedCount: number;
  matches: RuleMatch[];
  matched: Outcome;
  baseline: Outcome;
}

/** 单只标的的规则明细：符合区间与各区间日线切片。 */
interface RuleDetailResponse { instrument: Instrument; moveTolerance: number; result: RuleResult | null; chart: { matches: ChartSegment[] } | null }

/** 回测结果按日的一行。 */
interface BacktestDay { date: string; picks: number; hits: number; rate: number; meanForward: number }

interface BacktestResponse {
  window: number;
  horizon: number;
  percent: number;
  tolerance: number;
  /** 有效标的所需的最少相似区间样本数。 */
  minMatches: number;
  /** 有足够历史、参与回测的标的数。 */
  instruments: number;
  start: string | null;
  end: string | null;
  /** 有入选标的的交易日数。 */
  days: number;
  picks: number;
  hits: number;
  rate: number;
  meanForward: number;
  /** 入选时的历史比例（样本内）；旧快照可能缺省。 */
  matchedRate: number | null;
  /** 同期全历史无条件上涨比例（样本外对照）；旧快照可能缺省。 */
  baseline: number | null;
  daily: BacktestDay[];
}

/** 每日自动回测的一行快照（运行日 + 口径 + 汇总，不含逐日明细）。 */
interface BacktestRun {
  date: string;
  window: number;
  horizon: number;
  percent: number;
  tolerance: number;
  minMatches: number;
  instruments: number;
  start: string | null;
  end: string | null;
  days: number;
  picks: number;
  hits: number;
  rate: number;
  meanForward: number;
  /** 入选时的历史比例（样本内）；旧快照可能缺省。 */
  matchedRate: number | null;
  /** 同期全历史无条件上涨比例（样本外对照）；旧快照可能缺省。 */
  baseline: number | null;
}

interface BacktestRunsResponse { runs: BacktestRun[] }

/** 标的按「A 股 → 美股、指数 → 个股」分组，与国际惯例一致。 */
const GROUPS = [
  { key: "cn-index", label: "A 股指数", test: (item: Instrument) => item.market === "cn" && item.kind === "index" },
  { key: "cn-stock", label: "A 股个股", test: (item: Instrument) => item.market === "cn" && item.kind === "stock" },
  { key: "us-index", label: "美股指数", test: (item: Instrument) => item.market === "us" && item.kind === "index" },
  { key: "us-stock", label: "美股个股", test: (item: Instrument) => item.market === "us" && item.kind === "stock" },
] as const;

function groupInstruments(list: Instrument[]) {
  return GROUPS.map((group) => ({ ...group, items: list.filter(group.test) })).filter((group) => group.items.length > 0);
}

function pct(value: number, digits = 1): string {
  return `${(value * 100).toFixed(digits)}%`;
}

function signedPct(value: number, digits = 2): string {
  return `${value >= 0 ? "+" : ""}${(value * 100).toFixed(digits)}%`;
}

/** 涨用红（热）、跌用绿，与站内行情口径一致。 */
function tone(value: number): string {
  return value > 0 ? "text-hot" : value < 0 ? "text-ok" : "text-ink-2";
}

/** 相对基准的超额，单位是百分点（符合后上涨概率 − 无条件基准），带符号。 */
function excessText(value: number, digits = 1): string {
  return `${value >= 0 ? "+" : ""}${(value * 100).toFixed(digits)} 点`;
}

/** 比例的 95% Wilson 置信区间（小数）：小样本下比正态近似可靠，样本越多区间越窄。n ≤ 0 时退化为 [0, 0]。 */
function wilson(rate: number, n: number): [number, number] {
  if (n <= 0) return [0, 0];
  const z = 1.96;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (rate + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((rate * (1 - rate)) / n + z2 / (4 * n * n))) / denom;
  return [Math.max(0, center - half), Math.min(1, center + half)];
}

/** 一行状态提示：读取中、出错、空结果。 */
function Notice({ kind = "info", children }: { kind?: "info" | "error"; children: ReactNode }) {
  const style = kind === "error" ? "border border-hot/25 bg-hot-soft text-hot" : "well text-ink-3";
  return (
    <p role={kind === "error" ? "alert" : "status"} className={`mt-4 rounded-card px-5 py-4 text-[13px] leading-[1.75] ${style}`}>
      {children}
    </p>
  );
}

/** 可搜索的标的选器：下拉里带一个搜索框，按名称或代码过滤，仍按分组展示。 */
function InstrumentPicker({ instruments, value, onChange }: { instruments: Instrument[]; value: string; onChange: (code: string) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const current = instruments.find((item) => item.code === value);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const needle = query.trim().toLowerCase();
  const matched = needle
    ? instruments.filter((item) => item.name.toLowerCase().includes(needle) || item.code.toLowerCase().includes(needle))
    : instruments;
  const groups = groupInstruments(matched);

  const choose = (code: string) => {
    onChange(code);
    setOpen(false);
    setQuery("");
  };

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-haspopup="true"
        aria-expanded={open}
        aria-label="选择标的"
        onClick={() => setOpen((open) => !open)}
        className="inline-flex h-11 min-w-[11rem] items-center justify-between gap-2 rounded-full border border-line-strong bg-surface py-0 pl-3.5 pr-3 text-[16px] text-ink-2 outline-none transition-colors hover:border-ink-4 focus:border-accent lg:h-8 lg:text-[12.5px]"
      >
        <span className="truncate">{current?.name ?? "选择标的"}</span>
        <IconChevronDown size={14} className="shrink-0 text-ink-4" />
      </button>
      {open && (
        <div className="absolute left-0 top-full z-50 mt-1 w-[19rem] rounded-tile border border-line bg-raised shadow-[var(--shadow-pop)]">
          <div className="relative border-b border-line-soft p-2.5">
            <IconSearch size={15} className="pointer-events-none absolute left-5 top-1/2 -translate-y-1/2 text-ink-4" />
            <input
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索名称或代码"
              autoComplete="off"
              aria-label="搜索标的"
              className="h-9 w-full rounded-control bg-well pl-9 pr-8 text-[13px] text-ink outline-none ring-1 ring-inset ring-line-soft transition-colors placeholder:text-ink-4 hover:ring-line-strong focus:bg-surface focus:ring-accent"
            />
            {query && (
              <button
                type="button"
                aria-label="清空"
                onClick={() => setQuery("")}
                className="absolute right-5 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded-full text-ink-4 transition-colors hover:bg-bg-sunk hover:text-ink"
              >
                <IconClose size={13} />
              </button>
            )}
          </div>
          <ul className="max-h-[19rem] overflow-y-auto py-1">
            {groups.map((group) => (
              <li key={group.key}>
                <p className="px-3 pb-1 pt-2 text-[11px] font-medium text-ink-4">{group.label}</p>
                <ul>
                  {group.items.map((item) => {
                    const on = item.code === value;
                    return (
                      <li key={item.code}>
                        <button
                          type="button"
                          aria-current={on ? "true" : undefined}
                          onClick={() => choose(item.code)}
                          className={`flex w-full items-baseline justify-between gap-2 px-3 py-1.5 text-left text-[13px] transition-colors hover:bg-bg-sunk ${on ? "text-accent" : "text-ink-2"}`}
                        >
                          <span className="truncate">{item.name}</span>
                          <span className="num shrink-0 text-[11.5px] text-ink-4">{item.code}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
            {groups.length === 0 && <li className="px-3 py-4 text-center text-[12.5px] text-ink-4">没有匹配的标的</li>}
          </ul>
        </div>
      )}
    </div>
  );
}

/** 一组后续表现：上涨比例、样本量与均值中位。 */
function OutcomeCard({ label, hint, outcome }: { label: string; hint: string; outcome: Outcome }) {
  return (
    <div className="rounded-card border border-accent/30 bg-accent-soft/40 p-4">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-[13px] font-semibold text-ink-2">{label}</h3>
        <span className="text-[11.5px] text-ink-4">{hint}</span>
      </div>
      <div className="mt-2 flex items-baseline gap-1.5">
        <span className="num text-[30px] font-bold leading-none text-ink">{pct(outcome.upProbability)}</span>
        <span className="text-[12.5px] text-ink-3">后市上涨</span>
      </div>
      <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-line-soft" aria-hidden="true">
        <div className="h-full rounded-full bg-accent" style={{ width: `${Math.round(outcome.upProbability * 100)}%` }} />
      </div>
      <p className="mt-2.5 text-[12px] leading-relaxed text-ink-4">
        {outcome.up} / {outcome.count} 上涨 · 平均 <span className={`num ${tone(outcome.mean)}`}>{signedPct(outcome.mean)}</span> · 中位{" "}
        <span className={`num ${tone(outcome.median)}`}>{signedPct(outcome.median)}</span>
      </p>
    </div>
  );
}

/** 一个指标卡：大数字 + 说明，可选一行小字补充（如置信区间）。 */
function Stat({ label, value, tone: color, hint }: { label: string; value: ReactNode; tone?: string; hint?: ReactNode }) {
  return (
    <div className="rounded-card border border-line bg-surface px-4 py-3">
      <p className="text-[11.5px] text-ink-4">{label}</p>
      <p className={`num mt-1 text-[22px] font-bold leading-none ${color ?? "text-ink"}`}>{value}</p>
      {hint ? <p className="mt-1.5 text-[11px] leading-[1.5] text-ink-4">{hint}</p> : null}
    </div>
  );
}

/**
 * 命中率的三方对照：样本内比例（筛选当时看到的历史涨跌比例）、样本外命中率（入选后实际收涨比例，含 95% 区间）、
 * 全历史基准（同一观察期的无条件上涨比例）。样本内比例高、命中率却贴近基准、区间又宽，说明差别多半来自小样本噪声。
 */
function RateCompare({ matchedRate, rate, baseline, picks }: { matchedRate: number | null; rate: number; baseline: number | null; picks: number }) {
  const [lo, hi] = wilson(rate, picks);
  const gap = baseline === null ? null : rate - baseline;
  return (
    <div className="mt-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Stat label="样本内比例（筛选时看到）" value={matchedRate === null ? "—" : pct(matchedRate)} hint="恒 ≥ 设定的上涨比例门槛" />
        <Stat
          label="样本外命中率（入选后实际）"
          value={pct(rate)}
          tone={rate >= 0.5 ? "text-hot" : "text-ok"}
          hint={<>95% 区间 {pct(lo)} ~ {pct(hi)}（{picks} 次）</>}
        />
        <Stat label="全历史基准（无条件）" value={baseline === null ? "—" : pct(baseline)} hint="同一观察期、不看历史相似" />
      </div>
      <p className="mt-3 text-[12px] leading-[1.75] text-ink-4">
        样本内比例是筛选当时看到的历史涨跌比例，样本外命中率是入选后真正收涨的比例，基准是同一标的、同一观察期在全部交易日的无条件上涨比例。
        {gap === null ? null : <> 命中率比基准{gap >= 0 ? "高" : "低"} <span className="num">{pct(Math.abs(gap))}</span>。</>}
        若样本内比例高、命中率却贴近基准、且置信区间很宽，说明差距多半来自小样本噪声，而不是策略有效。
      </p>
    </div>
  );
}

/** 每日涨跌幅容差（百分点）：两段走势的每一天允许差这么多，越小越严格。 */
function ToleranceInput({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  return (
    <div className="flex items-center gap-2">
      <label htmlFor="analog-tolerance" className="text-[13px] text-ink-3">
        涨跌幅容差
      </label>
      <div className="relative">
        <input
          id="analog-tolerance"
          type="number"
          min={0}
          max={MAX_TOLERANCE}
          step={0.5}
          value={value}
          onChange={(event) => onChange(Math.max(0, Math.min(MAX_TOLERANCE, Number(event.target.value) || 0)))}
          className="num h-11 w-[7.5rem] rounded-full border border-line-strong bg-surface py-0 pl-3.5 pr-16 text-[15px] text-ink outline-none transition-colors hover:border-ink-4 focus:border-accent lg:h-8 lg:text-[12.5px]"
        />
        <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[12.5px] text-ink-4">个百分点</span>
      </div>
    </div>
  );
}

/** 窗口 / 往后看 / 上涨比例 / 涨跌幅容差四个参数的公共控制条。 */
function Params({ days, ahead, percent, tolerance, onDays, onAhead, onPercent, onTolerance }: {
  days: number;
  ahead: number;
  percent: number;
  tolerance: number;
  onDays: (n: number) => void;
  onAhead: (n: number) => void;
  onPercent: (n: number) => void;
  onTolerance: (n: number) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
      <div className="flex items-center gap-2">
        <span className="text-[13px] text-ink-3">观察窗口</span>
        <PillTabs
          layoutId="analog-window"
          size="sm"
          items={WINDOWS.map((n) => ({ key: String(n), label: `${n} 日` }))}
          active={String(days)}
          onSelect={(key) => onDays(Number(key))}
        />
      </div>
      <div className="flex items-center gap-2">
        <span className="text-[13px] text-ink-3">往后看</span>
        <PillTabs
          layoutId="analog-horizon"
          size="sm"
          items={HORIZONS.map((h) => ({ key: String(h), label: `${h} 日` }))}
          active={String(ahead)}
          onSelect={(key) => onAhead(Number(key))}
        />
      </div>
      <div className="flex items-center gap-2">
        <label htmlFor="analog-percent" className="text-[13px] text-ink-3">
          上涨比例 ≥
        </label>
        <div className="relative">
          <input
            id="analog-percent"
            type="number"
            min={0}
            max={100}
            step={5}
            value={percent}
            onChange={(event) => onPercent(Math.max(0, Math.min(100, Math.round(Number(event.target.value) || 0))))}
            className="num h-11 w-[5.5rem] rounded-full border border-line-strong bg-surface py-0 pl-3.5 pr-7 text-[15px] text-ink outline-none transition-colors hover:border-ink-4 focus:border-accent lg:h-8 lg:text-[12.5px]"
          />
          <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[12.5px] text-ink-4">%</span>
        </div>
      </div>
      <ToleranceInput value={tolerance} onChange={onTolerance} />
    </div>
  );
}

/** 行情来源：与编年史口径一致；美股指数那份数据集要求署名 History of Market。 */
function SourceLine({ instrument, asOf }: { instrument: Instrument; asOf: string }) {
  let source: ReactNode;
  if (instrument.market === "us" && instrument.kind === "index") {
    source = (
      <>
        标普 500、纳斯达克等指数序列收录自{" "}
        <a
          href="https://historyofmarket.com"
          target="_blank"
          rel="noreferrer"
          className="text-ink-3 underline decoration-dotted underline-offset-2 transition-colors hover:text-accent"
        >
          History of Market
        </a>
        （historyofmarket.com，数据 CC BY 4.0，只有收盘价，K 线由收盘价补出）
      </>
    );
  } else if (instrument.market === "us") {
    source = "腾讯证券美股行情接口（前复权日线）";
  } else if (instrument.kind === "index") {
    source = "腾讯证券公开行情接口（指数日线）";
  } else {
    source = "Tushare（前复权日线）";
  }
  return (
    <p className="mt-2 text-[11.5px] leading-relaxed text-ink-4">
      数据来源：{source}，最新到 <span className="num">{asOf}</span>，每个交易日收盘后更新。
    </p>
  );
}

/** 页脚固定的说明：讲清这只是描述性统计，不是预测。 */
function Disclaimer() {
  return (
    <section className="mt-10 rounded-card border border-line bg-bg-sunk/60 p-4 text-[12px] leading-[1.8] text-ink-4 sm:p-5">
      <h2 className="text-[12.5px] font-semibold text-ink-3">关于这份统计</h2>
      <p className="mt-2">
        这里只用历史收盘价。「走势」= 每日相对前一交易日的涨跌（方向 + 幅度）：只有每一天方向都与当前窗口一致、且每日涨跌幅之差都在容差
        （默认 ±1 个百分点）以内的区间才算相似，再按每日涨跌幅的接近程度（皮尔逊相关系数）排序挑出最像的若干段。相似与价位高低无关，容差越小越严格。
      </p>
      <p className="mt-2">
        它是历史样本的描述性统计，<strong className="font-semibold text-ink-3">不是对未来涨跌的预测</strong>。样本量偏小、历史区间相互重叠、市场结构变化都会让比例失真，请务必展开「全历史基准」对照着看。
      </p>
      <p className="mt-2">股市有风险，投资需谨慎。</p>
    </section>
  );
}

/** 走势视图：单只标的的相似区间与对照图。 */
function TrendView({ code, onCode }: { code: string; onCode: (code: string) => void }) {
  const [instruments, setInstruments] = useState<Instrument[]>([]);
  const [listReady, setListReady] = useState(false);
  const [listFailed, setListFailed] = useState(false);
  const [days, setDays] = useState<number>(WINDOWS[0]);
  const [ahead, setAhead] = useState<number>(HORIZONS[0]);
  const [tolerance, setTolerance] = useState<number>(DEFAULT_TOLERANCE);
  const [data, setData] = useState<AnalogResponse | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  /** 图上正在看哪一段："current" 或某个相似区间的序号。 */
  const [picked, setPicked] = useState("current");
  const [showBaseline, setShowBaseline] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/analogs/instruments", { signal: controller.signal })
      .then((res) => (res.ok ? (res.json() as Promise<{ instruments: Instrument[] }>) : Promise.reject(new Error("api"))))
      .then((body) => {
        setInstruments(body.instruments);
        onCode(code || body.instruments[0]?.code || "");
        setListReady(true);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setListFailed(true);
          setListReady(true);
        }
      });
    return () => controller.abort();
    // 只在挂载时读一次清单；选中的标的由外面保持。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!code) return;
    const controller = new AbortController();
    setLoaded(false);
    setFailed(false);
    fetch(`/api/analogs?code=${encodeURIComponent(code)}&n=${days}&h=${ahead}&t=${tolerance}`, { signal: controller.signal })
      .then((res) => (res.ok ? (res.json() as Promise<AnalogResponse>) : Promise.reject(new Error("api"))))
      .then((body) => {
        setData(body);
        setLoaded(true);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [code, days, ahead, tolerance]);

  // 换了标的或口径后回到「当前走势」，不要停在上一只的某个历史区间上。
  useEffect(() => {
    setPicked("current");
  }, [data]);

  const result = data?.result ?? null;
  const chart = data?.chart ?? null;

  let body: ReactNode;
  if (listFailed) {
    body = <Notice kind="error">读取标的清单失败，请稍后重试。</Notice>;
  } else if (!listReady) {
    body = <Notice>正在读取…</Notice>;
  } else if (instruments.length === 0) {
    body = <Notice>还没有可分析的标的。等行情同步完成后回来看看。</Notice>;
  } else if (failed) {
    body = <Notice kind="error">计算失败，请稍后重试。</Notice>;
  } else if (!loaded || !data) {
    body = <Notice>正在计算…</Notice>;
  } else if (!result || !chart) {
    body = <Notice>这只标的的历史样本不足以放进一个完整的对比窗口，换个标的或窗口再试。</Notice>;
  } else {
    const segments = [
      { key: "current", label: "当前走势", segment: chart.current },
      ...chart.matches.map((segment, index) => ({ key: String(index), label: `${segment.windowStart.slice(2)}~${segment.windowEnd.slice(2)}`, segment })),
    ];
    const active = segments.find((item) => item.key === picked) ?? segments[0]!;
    const pick = (key: string) => {
      setPicked(key);
      document.getElementById("analog-chart")?.scrollIntoView({ behavior: "smooth", block: "start" });
    };

    body = (
      <>
        <section className="mt-4 rounded-card border border-line bg-surface p-4 sm:p-5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-3">
            <span className="text-[13px] text-ink-3">标的</span>
            <InstrumentPicker instruments={instruments} value={code} onChange={onCode} />
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-3">
            <div className="flex items-center gap-2">
              <span className="text-[13px] text-ink-3">观察窗口</span>
              <PillTabs
                layoutId="analog-window"
                size="sm"
                items={WINDOWS.map((n) => ({ key: String(n), label: `${n} 日` }))}
                active={String(days)}
                onSelect={(key) => setDays(Number(key))}
              />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[13px] text-ink-3">往后看</span>
              <PillTabs
                layoutId="analog-horizon"
                size="sm"
                items={HORIZONS.map((h) => ({ key: String(h), label: `${h} 日` }))}
                active={String(ahead)}
                onSelect={(key) => setAhead(Number(key))}
              />
            </div>
            <ToleranceInput value={tolerance} onChange={setTolerance} />
          </div>
        </section>

        <section className="mt-5">
          <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
            <h2 className="text-[17px] font-bold text-ink">{data.instrument.name}</h2>
            <span className="num text-[12.5px] text-ink-4">{data.instrument.code}</span>
            <span className="text-[11.5px] text-ink-4">
              {MARKET[data.instrument.market]} · {KIND[data.instrument.kind]}
            </span>
          </div>
          <p className="well mt-2.5 rounded-card px-4 py-3 text-[12.5px] leading-[1.75] text-ink-3">
            当前形态：最近 <span className="num">{result.window}</span> 个交易日（
            <span className="num">{result.windowStart}</span> ~ <span className="num">{result.asOf}</span>）区间{" "}
            <span className={`num font-medium ${tone(result.current)}`}>{signedPct(result.current)}</span>；逐日方向一致、涨跌幅在
            <span className="num"> ±{data.tolerance}</span> 个百分点内的历史区间共 <span className="num">{result.matchedCount}</span> 段。
          </p>
          <SourceLine instrument={data.instrument} asOf={result.asOf} />
        </section>

        <section className="mt-4 space-y-3">
          <OutcomeCard label={`相似区间（${result.matchedCount} 段）`} hint="逐日方向一致、涨跌幅在容差内" outcome={result.matched} />
          <p className="text-[11.5px] leading-relaxed text-ink-4">
            图上按「每日涨跌幅的相似度」从高到低展示最像的 <span className="num">{result.matches.length}</span> 段，
            两两至少间隔 <span className="num">{result.window + result.horizon}</span> 个交易日，避免同一段行情重复计数。
          </p>
          <div className="rounded-card border border-line bg-bg-sunk/40">
            <button
              type="button"
              aria-expanded={showBaseline}
              onClick={() => setShowBaseline((open) => !open)}
              className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
            >
              <span className="text-[12.5px] text-ink-3">
                对照全历史基准 · 后市上涨 <span className="num text-ink-2">{pct(result.baseline.upProbability)}</span>
                <span className="text-ink-4">（全部 <span className="num">{result.baseline.count}</span> 个交易日）</span>
              </span>
              <IconChevronDown size={15} className={`shrink-0 text-ink-4 transition-transform ${showBaseline ? "rotate-180" : ""}`} />
            </button>
            {showBaseline && (
              <p className="border-t border-line-soft px-4 py-3 text-[12px] leading-relaxed text-ink-4">
                {result.baseline.up} / {result.baseline.count} 上涨 · 平均{" "}
                <span className={`num ${tone(result.baseline.mean)}`}>{signedPct(result.baseline.mean)}</span> · 中位{" "}
                <span className={`num ${tone(result.baseline.median)}`}>{signedPct(result.baseline.median)}</span>。这是历史上每一个能看满{" "}
                {result.horizon} 个交易日的交易日的涨跌比例，用来对照「相似区间」是否明显偏离常态。
              </p>
            )}
          </div>
        </section>

        <section id="analog-chart" className="mt-4 scroll-mt-4 rounded-card border border-line bg-surface p-3 sm:p-5">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="text-[13px] font-semibold text-ink-2">走势对照</h3>
            <span className="text-[11.5px] text-ink-4">日 K 线（前复权）</span>
          </div>
          <div className="mt-2.5 flex gap-2 overflow-x-auto pb-1">
            {segments.map((item) => {
              const on = item.key === picked;
              return (
                <button
                  key={item.key}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setPicked(item.key)}
                  className={`inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-[12.5px] transition-colors ${on ? "border-accent/35 bg-accent-soft text-accent" : "border-line-strong bg-surface text-ink-2 hover:border-ink-4 hover:text-ink"}`}
                >
                  {item.label}
                  {item.segment.forward !== null && <span className={`num ${tone(item.segment.forward)}`}>{signedPct(item.segment.forward)}</span>}
                </button>
              );
            })}
          </div>
          <div className="mt-2 h-[320px] w-full sm:h-[380px]" role="img" aria-label={`${data.instrument.name} ${active.label} 走势`}>
            <AnalogChart segment={active.segment} />
          </div>
          <p className="mt-2 text-[11.5px] leading-relaxed text-ink-4">
            {active.key === "current"
              ? `当前窗口：最近 ${result.window} 个交易日（${result.windowStart} ~ ${result.asOf}）。`
              : `相似区间 ${active.segment.windowStart} ~ ${active.segment.windowEnd}，相关 ${(active.segment.correlation ?? 0).toFixed(2)}；之后 ${result.horizon} 个交易日${active.segment.forward !== null ? ` ${signedPct(active.segment.forward)}` : ""}。`}
            深色阴影是「相似窗口」，历史区间的另一段阴影是窗口之后 {result.horizon} 日；前后留了若干交易日当上下文。
          </p>
        </section>

        <section className="mt-6">
          <h3 className="border-b border-line pb-2.5 text-[14px] font-bold text-ink">相似的历史区间</h3>
          <ul className="divide-y divide-line-soft">
            {result.matches.map((match, index) => {
              const on = picked === String(index);
              return (
                <li key={match.date}>
                  <button
                    type="button"
                    aria-pressed={on}
                    onClick={() => pick(String(index))}
                    className={`flex w-full items-center gap-3 py-2.5 text-left transition-colors hover:bg-bg-sunk/50 ${on ? "bg-accent-soft/30" : ""}`}
                  >
                    <span className="num w-5 shrink-0 text-[12px] text-ink-4">{index + 1}</span>
                    <span className="num min-w-0 flex-1 truncate text-[13px] text-ink-2">
                      {match.start} ~ {match.date}
                    </span>
                    <span className="num shrink-0 text-[12.5px] text-ink-3">相关 {match.correlation.toFixed(2)}</span>
                    <span className={`num w-16 shrink-0 text-right text-[13px] font-medium ${tone(match.forward)}`}>{signedPct(match.forward)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      </>
    );
  }

  return <div className="mt-4">{body}</div>;
}

/** 筛选视图：列出当前口径下全部达标标的。 */
function ScreenView({ onPick }: { onPick: (code: string) => void }) {
  const [days, setDays] = useState<number>(WINDOWS[0]);
  const [ahead, setAhead] = useState<number>(HORIZONS[0]);
  const [percent, setPercent] = useState<number>(DEFAULT_PERCENT);
  const [tolerance, setTolerance] = useState<number>(DEFAULT_TOLERANCE);
  const [result, setResult] = useState<ScreenResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  const run = () => {
    setLoading(true);
    setFailed(false);
    fetch(`/api/analogs/screen?n=${days}&h=${ahead}&p=${percent}&t=${tolerance}`)
      .then((res) => (res.ok ? (res.json() as Promise<ScreenResponse>) : Promise.reject(new Error("api"))))
      .then((body) => {
        setResult(body);
        setLoading(false);
      })
      .catch(() => {
        setFailed(true);
        setLoading(false);
      });
  };

  return (
    <div className="mt-4">
      <section className="rounded-card border border-line bg-surface p-4 sm:p-5">
        <Params days={days} ahead={ahead} percent={percent} tolerance={tolerance} onDays={setDays} onAhead={setAhead} onPercent={setPercent} onTolerance={setTolerance} />
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
          <button
            type="button"
            disabled={loading}
            onClick={run}
            className="inline-flex h-11 items-center rounded-full bg-accent px-5 text-[14px] font-medium text-white outline-none transition-opacity hover:opacity-90 disabled:opacity-50 lg:h-8 lg:text-[12.5px]"
          >
            {loading ? "筛选中…" : "开始筛选"}
          </button>
          <span className="text-[11.5px] text-ink-4">
            按当前窗口与往后参数，在全部标的里找出相似区间后市上涨比例 ≥ 阈值、且相似区间样本 ≥ {MIN_MATCHES} 段的标的（样本太少的比例不可外推）。
          </span>
        </div>
      </section>

      {failed ? (
        <Notice kind="error">筛选失败，请稍后重试。</Notice>
      ) : result ? (
        <>
          <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="达标标的" value={`${result.count} 只`} />
            <Stat label="口径" value={`${result.window} 日 → ${result.horizon} 日`} />
            <Stat label="上涨比例" value={`≥ ${result.percent}%`} />
            <Stat label="涨跌幅容差" value={`±${result.tolerance} 点`} />
          </div>
          {result.results.length === 0 ? (
            <Notice>当前阈值下没有标的达标，调低比例或换一组窗口参数再试。</Notice>
          ) : (
            <section className="mt-4 rounded-card border border-line bg-surface">
              <ul className="divide-y divide-line-soft">
                {result.results.map((hit) => (
                  <li key={hit.code}>
                    <button
                      type="button"
                      onClick={() => onPick(hit.code)}
                      className="flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-bg-sunk/50"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13.5px] font-medium text-ink">{hit.name}</span>
                        <span className="num text-[11.5px] text-ink-4">
                          {hit.code} · {MARKET[hit.market]} {KIND[hit.kind]} · 样本 <span className="num">{hit.matchedCount}</span> 段
                        </span>
                      </span>
                      <span className={`num shrink-0 text-[12.5px] ${tone(hit.current)}`}>近期 {signedPct(hit.current)}</span>
                      <span className="num w-16 shrink-0 text-right text-[15px] font-bold text-ink">{pct(hit.matched.upProbability)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      ) : null}
    </div>
  );
}

/** 一条固定规则的中文描述，如「连跌 5 日」「连跌 5 日且累计跌幅 ≈ 5%（±1 点）」。 */
function ruleText(streak: number, direction: "down" | "up", move: number | null, moveTolerance: number): string {
  const base = `${direction === "down" ? "连跌" : "连涨"} ${streak} 日`;
  if (move === null) return base;
  return `${base}、且累计${direction === "down" ? "跌" : "涨"}幅 ≈ ${move}%（±${moveTolerance} 点）`;
}

/** 最近 N 日的涨跌形态：涨红、跌绿、平灰，与站内行情口径一致。 */
function RecentStreak({ recent }: { recent: number[] }) {
  return (
    <span className="inline-flex items-center gap-[3px] align-middle">
      {recent.map((dir, index) => (
        <span
          key={index}
          className={`num inline-grid size-[17px] place-items-center rounded-[5px] text-[11px] font-medium ${dir > 0 ? "bg-hot-soft text-hot" : dir < 0 ? "bg-ok-soft text-ok" : "bg-bg-sunk text-ink-4"}`}
        >
          {dir > 0 ? "涨" : dir < 0 ? "跌" : "平"}
        </span>
      ))}
    </span>
  );
}

/**
 * 当下与规则的距离：末尾连续同向的天数离 streak 还差几日。
 * 已凑齐（设了幅度时还要落在容差内）＝已符合；最近一个交易日反向＝最近反向。
 */
function approachText(approach: RuleApproach, streak: number, direction: "down" | "up"): { label: string; tone: string; hint: string } {
  const way = direction === "down" ? "跌" : "涨";
  if (approach.matched) {
    return { label: "已符合", tone: "text-accent", hint: `最近 ${streak} 个交易日正好是「连${way} ${streak} 日」，眼下就踩在这条规则上。` };
  }
  if (approach.trailing === 0) {
    return { label: "最近反向", tone: "text-ink-4", hint: `最近一个交易日没有${way}，眼下还没开始走这条规则的形态。` };
  }
  const left = Math.max(1, streak - approach.trailing);
  return { label: `差 ${left} 日`, tone: "text-ink-2", hint: `已经连${way} ${approach.trailing} 日，再连${way} ${left} 日就凑齐「连${way} ${streak} 日」。` };
}

/**
 * 规则视图：把「连续 N 日同向、累计幅度可限定」这套固定规则套进全部标的历史，列出符合区间样本足够的标的，
 * 默认按「符合后上涨概率 − 无条件基准」的超额从高到低——超额为正，说明这条规则出现后比该标的的常态更容易上涨。
 * 参数一改就自动重跑（进本页也会先跑一次），不用再点按钮；点某只标的展开它符合的区间清单与 K 线。
 * 历史统计之外，每只标的还会标出「最近 N 日的形态」和离这条规则还差几日，方便对照现状挑出眼下正在接近的。
 */
function RuleView() {
  const [direction, setDirection] = useState<"down" | "up">("down");
  const [streak, setStreak] = useState<number>(WINDOWS[0]);
  const [ahead, setAhead] = useState<number>(HORIZONS[0]);
  /** 上涨比例阈值（百分数）：只保留历史概率 ≥ 它的标的；0 表示不限。 */
  const [percent, setPercent] = useState<number>(0);
  /** 是否限定累计幅度；勾上后幅度与容差才生效。 */
  const [moveOn, setMoveOn] = useState(false);
  const [move, setMove] = useState<number>(5);
  const [moveTolerance, setMoveTolerance] = useState<number>(DEFAULT_TOLERANCE);
  const [result, setResult] = useState<RuleListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  /** 结果列表按哪一列从高到低排；默认「相对基准」，与后端口径一致。 */
  const [sort, setSort] = useState<"excess" | "probability">("excess");
  /** 是否展开「显示全部」。 */
  const [showAll, setShowAll] = useState(false);
  /** 是否只看当下接近的（已符合或再走 1 个交易日就凑齐）；纯前端过滤，不影响接口口径。 */
  const [nearOnly, setNearOnly] = useState(false);
  /** 失败后手动重试用：变一下就重新触发下面那次自动筛选。 */
  const [tick, setTick] = useState(0);
  /** 展开看区间的标的代码；空串表示没有展开。 */
  const [code, setCode] = useState("");
  const [detail, setDetail] = useState<RuleDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailFailed, setDetailFailed] = useState(false);
  /** 图上正在看哪一段区间。 */
  const [picked, setPicked] = useState(0);

  // 参数一变就自动重跑（含进本页的第一次），省掉「必须先点一下」的门槛；连点参数时只留最后一次。
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setLoading(true);
      setFailed(false);
      setShowAll(false);
      const query = `n=${streak}&h=${ahead}&dir=${direction}&p=${percent}${moveOn ? `&m=${move}&mt=${moveTolerance}` : ""}`;
      fetch(`/api/analogs/rules?${query}`, { signal: controller.signal })
        .then((res) => (res.ok ? (res.json() as Promise<RuleListResponse>) : Promise.reject(new Error("api"))))
        .then((body) => {
          setResult(body);
          setSort("excess");
          setLoading(false);
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          setFailed(true);
          setLoading(false);
        });
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [direction, streak, ahead, percent, moveOn, move, moveTolerance, tick]);

  // 展开的区间用「已跑出来那次」的参数（result）去读，避免改了参数栏后与列表口径对不上。
  useEffect(() => {
    if (!code || !result) return;
    const controller = new AbortController();
    setDetailLoading(true);
    setDetailFailed(false);
    const query = `n=${result.streak}&h=${result.horizon}&dir=${result.direction}${result.move !== null ? `&m=${result.move}&mt=${result.moveTolerance}` : ""}`;
    fetch(`/api/analogs/rule?code=${encodeURIComponent(code)}&${query}`, { signal: controller.signal })
      .then((res) => (res.ok ? (res.json() as Promise<RuleDetailResponse>) : Promise.reject(new Error("api"))))
      .then((body) => {
        setDetail(body);
        setPicked(0);
        setDetailLoading(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setDetailFailed(true);
          setDetailLoading(false);
        }
      });
    return () => controller.abort();
  }, [code, result]);

  const segments = detail?.chart?.matches ?? [];
  const active = segments[picked] ?? segments[0] ?? null;

  /** 这条规则下样本达标标的的参照：用来看「胜率多少算高」，也是阈值设多少才不会一只不剩。 */
  const reference = result?.reference ?? null;
  /** 相对基准的超额（百分点）：符合后上涨概率 − 无条件基准。 */
  const excess = (hit: RuleHit) => hit.matched.upProbability - hit.baseline.upProbability;
  const rows = [...(result?.results ?? [])].sort((a, b) =>
    sort === "probability"
      ? b.matched.upProbability - a.matched.upProbability || b.matchedCount - a.matchedCount
      : excess(b) - excess(a) || b.matched.upProbability - a.matched.upProbability || b.matchedCount - a.matchedCount,
  );
  // 只看当下接近的：按已跑出来那次的连续天数算，已符合或再走 1 个交易日就凑齐。
  const shownStreak = result?.streak ?? streak;
  const isNear = (hit: RuleHit) => hit.approach !== null && (hit.approach.matched || hit.approach.trailing >= shownStreak - 1);
  const listed = nearOnly ? rows.filter(isNear) : rows;
  const page = showAll ? listed : listed.slice(0, RULE_PREVIEW);
  const nearCount = rows.filter(isNear).length;
  // 展开的这只标的的当下形态：列表响应里已经带回，直接用，不必再请求一次。
  const approached = result?.results.find((hit) => hit.code === code)?.approach ?? null;
  const approachedText = approached && result ? approachText(approached, result.streak, result.direction) : null;
  const ruleLabel = ruleText(streak, direction, moveOn ? move : null, moveTolerance);

  return (
    <div className="mt-4">
      <section className="rounded-card border border-line bg-surface p-4 sm:p-5">
        <div className="well rounded-card px-4 py-3">
          <p className="text-[13px] font-semibold text-ink-2">怎么用</p>
          <ol className="mt-1.5 grid gap-1 text-[12.5px] leading-[1.7] text-ink-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-4">
            <li>
              <span className="num text-ink-4">1 </span>选一条规则：连续几日同向，可再加累计幅度。
            </li>
            <li>
              <span className="num text-ink-4">2 </span>看哪些标的历史上符合它，并挑「相对基准」为正的——出现这条规则后，比不看走势的常态更容易上涨。
            </li>
            <li>
              <span className="num text-ink-4">3 </span>再看每行的「最近 {streak} 日」：状态是「已符合」或「差 1 日」的，眼下正接近这条规则，可以重点关注。
            </li>
            <li>
              <span className="num text-ink-4">4 </span>点开某只标的，看它历次符合的区间和之后的走法。
            </li>
          </ol>
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            <span className="text-[11.5px] text-ink-4">示例规则</span>
            {RULE_PRESETS.map((preset) => {
              const on = preset.direction === direction && preset.streak === streak && (preset.move !== null) === moveOn && (preset.move === null || preset.move === move);
              return (
                <button
                  key={preset.label}
                  type="button"
                  aria-pressed={on}
                  onClick={() => {
                    setDirection(preset.direction);
                    setStreak(preset.streak);
                    setMoveOn(preset.move !== null);
                    if (preset.move !== null) {
                      setMove(preset.move);
                      setMoveTolerance(DEFAULT_TOLERANCE);
                    }
                  }}
                  className={`inline-flex h-8 items-center rounded-full border px-3 text-[12px] transition-colors ${on ? "border-accent/35 bg-accent-soft text-accent" : "border-line-strong bg-surface text-ink-2 hover:border-ink-4 hover:text-ink"}`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-3">
          <div className="flex items-center gap-2">
            <span className="text-[13px] text-ink-3">方向</span>
            <PillTabs
              layoutId="rule-direction"
              size="sm"
              items={[
                { key: "down", label: "连跌" },
                { key: "up", label: "连涨" },
              ]}
              active={direction}
              onSelect={(key) => setDirection(key as "down" | "up")}
            />
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[13px] text-ink-3">连续</span>
            <PillTabs
              layoutId="rule-streak"
              size="sm"
              items={WINDOWS.map((n) => ({ key: String(n), label: `${n} 日` }))}
              active={String(streak)}
              onSelect={(key) => setStreak(Number(key))}
            />
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[13px] text-ink-3">往后看</span>
            <PillTabs
              layoutId="rule-horizon"
              size="sm"
              items={HORIZONS.map((h) => ({ key: String(h), label: `${h} 日` }))}
              active={String(ahead)}
              onSelect={(key) => setAhead(Number(key))}
            />
          </div>
          <div className="flex items-center gap-2">
            <label htmlFor="rule-percent" className="text-[13px] text-ink-3">
              上涨概率 ≥
            </label>
            <div className="relative">
              <input
                id="rule-percent"
                type="number"
                min={0}
                max={100}
                step={5}
                value={percent}
                onChange={(event) => setPercent(Math.max(0, Math.min(100, Math.round(Number(event.target.value) || 0))))}
                className="num h-11 w-[5.5rem] rounded-full border border-line-strong bg-surface py-0 pl-3.5 pr-7 text-[15px] text-ink outline-none transition-colors hover:border-ink-4 focus:border-accent lg:h-8 lg:text-[12.5px]"
              />
              <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[12.5px] text-ink-4">%</span>
            </div>
            <span className="text-[11.5px] text-ink-4">0 不限</span>
          </div>
        </div>
        {reference && (
          <p className="mt-2 text-[11.5px] leading-relaxed text-ink-4">
            这条规则下样本达标的标的，符合后上涨概率中位约 <span className="num text-ink-3">{pct(reference.upProbability)}</span>
            、各自的无条件基准中位约 <span className="num text-ink-3">{pct(reference.baseline)}</span>；阈值设得太高会一只都不剩。
          </p>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-3">
          <label className="flex items-center gap-2 text-[13px] text-ink-3">
            <input
              type="checkbox"
              checked={moveOn}
              onChange={(event) => setMoveOn(event.target.checked)}
              className="size-4 accent-[var(--accent)]"
            />
            限定累计幅度
          </label>
          {moveOn && (
            <>
              <div className="flex items-center gap-2">
                <label htmlFor="rule-move" className="text-[13px] text-ink-3">
                  累计{direction === "down" ? "跌" : "涨"}幅 ≈
                </label>
                <div className="relative">
                  <input
                    id="rule-move"
                    type="number"
                    min={0}
                    max={50}
                    step={1}
                    value={move}
                    onChange={(event) => setMove(Math.max(0, Math.min(50, Number(event.target.value) || 0)))}
                    className="num h-11 w-[6rem] rounded-full border border-line-strong bg-surface py-0 pl-3.5 pr-7 text-[15px] text-ink outline-none transition-colors hover:border-ink-4 focus:border-accent lg:h-8 lg:text-[12.5px]"
                  />
                  <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[12.5px] text-ink-4">%</span>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <label htmlFor="rule-move-tol" className="text-[13px] text-ink-3">
                  幅度容差 ±
                </label>
                <div className="relative">
                  <input
                    id="rule-move-tol"
                    type="number"
                    min={0}
                    max={MAX_TOLERANCE}
                    step={0.5}
                    value={moveTolerance}
                    onChange={(event) => setMoveTolerance(Math.max(0, Math.min(MAX_TOLERANCE, Number(event.target.value) || 0)))}
                    className="num h-11 w-[6rem] rounded-full border border-line-strong bg-surface py-0 pl-3.5 pr-14 text-[15px] text-ink outline-none transition-colors hover:border-ink-4 focus:border-accent lg:h-8 lg:text-[12.5px]"
                  />
                  <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[12.5px] text-ink-4">个百分点</span>
                </div>
              </div>
            </>
          )}
        </div>
        <p className="mt-3 text-[11.5px] leading-relaxed text-ink-4">
          {loading
            ? "筛选中…"
            : `把「${ruleLabel}」套进全部标的历史，找出符合区间样本 ≥ ${MIN_MATCHES} 段的标的${percent > 0 ? `、且符合后上涨概率 ≥ ${percent}%` : ""}，按「相对基准」从高到低。`}
        </p>
      </section>

      {failed ? (
        <Notice kind="error">
          筛选失败，请稍后重试。
          <button type="button" onClick={() => setTick((value) => value + 1)} className="ml-2 underline transition-opacity hover:opacity-80">
            重试
          </button>
        </Notice>
      ) : result ? (
        <>
          <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-5">
            <Stat label="达标标的" value={`${result.count} 只`} />
            <Stat label="规则" value={ruleText(result.streak, result.direction, result.move, result.moveTolerance)} />
            <Stat label="往后看" value={`${result.horizon} 日`} />
            <Stat label="上涨概率阈值" value={result.percent > 0 ? `≥ ${result.percent}%` : "不限"} />
            <Stat
              label="样本达标标的中位胜率"
              value={reference ? pct(reference.upProbability) : "—"}
              hint={reference ? `无条件基准中位 ${pct(reference.baseline)}` : undefined}
            />
          </div>
          {rows.length === 0 ? (
            <Notice>
              没有标的达到「符合后上涨概率 ≥ {result.percent}%」。
              {reference
                ? `这条规则下样本达标的标的，中位胜率约 ${pct(reference.upProbability)}、无条件基准中位约 ${pct(reference.baseline)}——把阈值调到 ${Math.floor(reference.upProbability * 100)}% 附近再看，或换一组参数（放宽幅度、减少连续天数）。`
                : "换一组参数（放宽幅度、减少连续天数）再试。"}
            </Notice>
          ) : (
            <>
              <div className="mt-4 flex flex-wrap items-baseline gap-x-3 gap-y-1.5">
                <label className="flex items-center gap-2 text-[12.5px] text-ink-3" title="只留当下正好符合这条规则、或再走 1 个交易日就凑齐的标的。">
                  <input
                    type="checkbox"
                    checked={nearOnly}
                    onChange={(event) => {
                      setNearOnly(event.target.checked);
                      setShowAll(false);
                    }}
                    className="size-4 accent-[var(--accent)]"
                  />
                  只看当下接近的
                </label>
                <span className="num text-[11.5px] text-ink-4">
                  {nearCount} / {rows.length} 只
                </span>
                <span className="text-[11.5px] leading-relaxed text-ink-4">
                  「最近 {result.streak} 日」是近 {result.streak} 个交易日的涨跌；后面的状态说明它离这条规则还有多远。
                </span>
              </div>
              {listed.length === 0 ? (
                <Notice>
                  眼下没有标的正接近这条规则（已符合或只差 1 日）。取消勾选可以看全部 <span className="num">{rows.length}</span> 只，
                  或直接点某只标的看它历史上符合的区间。
                </Notice>
              ) : (
                <section className="mt-3 overflow-hidden rounded-card border border-line bg-surface">
                  <div className="flex items-center gap-3 border-b border-line-soft bg-bg-sunk/40 px-4 py-2">
                    <span className="min-w-0 flex-1 text-[11.5px] text-ink-4">标的 · 符合区间 · 无条件基准 · 当下走势</span>
                    <button
                      type="button"
                      onClick={() => setSort("probability")}
                      title="历史上这条规则出现的区间里，之后观察期内收涨的比例。"
                      className={`w-[5.25rem] shrink-0 text-right text-[11.5px] transition-colors hover:text-ink-2 ${sort === "probability" ? "text-ink-2" : "text-ink-4"}`}
                    >
                      符合后上涨概率{sort === "probability" ? " ↓" : ""}
                    </button>
                    <button
                      type="button"
                      onClick={() => setSort("excess")}
                      title="符合后上涨概率 − 无条件基准，单位是百分点；正数表示出现这条规则后，比不看走势的常态更容易上涨。"
                      className={`w-[4.5rem] shrink-0 text-right text-[11.5px] transition-colors hover:text-ink-2 ${sort === "excess" ? "text-ink-2" : "text-ink-4"}`}
                    >
                      相对基准{sort === "excess" ? " ↓" : ""}
                    </button>
                  </div>
                  <ul className="divide-y divide-line-soft">
                    {page.map((hit) => {
                      const on = hit.code === code;
                      const gap = excess(hit);
                      const recent = hit.approach ? approachText(hit.approach, result.streak, result.direction) : null;
                      return (
                        <li key={hit.code}>
                          <button
                            type="button"
                            aria-pressed={on}
                            onClick={() => setCode(on ? "" : hit.code)}
                            className={`flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-bg-sunk/50 ${on ? "bg-accent-soft/30" : ""}`}
                          >
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-[13.5px] font-medium text-ink">{hit.name}</span>
                              <span className="num block truncate text-[11.5px] text-ink-4">
                                {hit.code} · {MARKET[hit.market]} {KIND[hit.kind]} · 符合 <span className="num">{hit.matchedCount}</span> 段 · 基准{" "}
                                {pct(hit.baseline.upProbability)}
                              </span>
                              {hit.approach && recent && (
                                <span className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11.5px] text-ink-4">
                                  <span className="num">最近 {result.streak} 日</span>
                                  <RecentStreak recent={hit.approach.recent} />
                                  <span className={`font-medium ${recent.tone}`} title={recent.hint}>
                                    {recent.label}
                                  </span>
                                </span>
                              )}
                            </span>
                            <span className="num w-[5.25rem] shrink-0 text-right text-[15px] font-bold text-ink">{pct(hit.matched.upProbability)}</span>
                            <span className={`num w-[4.5rem] shrink-0 text-right text-[14px] font-semibold ${tone(gap)}`}>{excessText(gap)}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                  {listed.length > RULE_PREVIEW && (
                    <div className="border-t border-line-soft px-4 py-2.5 text-center">
                      <button type="button" onClick={() => setShowAll((value) => !value)} className="text-[12.5px] text-accent transition-opacity hover:opacity-80">
                        {showAll ? `只显示前 ${RULE_PREVIEW} 只` : `显示全部 ${listed.length} 只`}
                      </button>
                    </div>
                  )}
                </section>
              )}
            </>
          )}
        </>
      ) : null}

      {code && (
        <section className="mt-5 rounded-card border border-line bg-surface p-4 sm:p-5">
          {detailLoading ? (
            <Notice>正在读取符合区间…</Notice>
          ) : detailFailed ? (
            <Notice kind="error">读取区间失败，请稍后重试。</Notice>
          ) : detail?.result && active ? (
            <>
              <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                <h2 className="text-[17px] font-bold text-ink">{detail.instrument.name}</h2>
                <span className="num text-[12.5px] text-ink-4">{detail.instrument.code}</span>
                <span className="text-[11.5px] text-ink-4">
                  {MARKET[detail.instrument.market]} · {KIND[detail.instrument.kind]}
                </span>
                <button
                  type="button"
                  onClick={() => setCode("")}
                  className="ml-auto text-[12px] text-ink-4 transition-colors hover:text-ink"
                >
                  收起
                </button>
              </div>
              <p className="well mt-2.5 rounded-card px-4 py-3 text-[12.5px] leading-[1.75] text-ink-3">
                规则「<span className="num">{ruleText(detail.result.streak, detail.result.direction, detail.result.move, detail.result.moveTolerance)}</span>
                」在 <span className="num">{detail.result.historyStart}</span> ~ <span className="num">{detail.result.asOf}</span> 的历史里共出现{" "}
                <span className="num">{detail.result.matchedCount}</span> 段（更长行情里每个满足条件的窗口各算一段）。
              </p>
              {approached && approachedText && (
                <div className="well mt-2 rounded-card px-4 py-3 text-[12.5px] leading-[1.75] text-ink-3">
                  <span className="mr-1.5 inline-flex flex-wrap items-center gap-1.5 align-middle">
                    <span className="font-semibold text-ink-2">当下</span>
                    <span className="num text-ink-4">最近 {detail.result.streak} 日</span>
                    <RecentStreak recent={approached.recent} />
                    <span className={`font-semibold ${approachedText.tone}`}>{approachedText.label}</span>
                  </span>
                  <span className="text-ink-4">
                    （这段累计 <span className={`num ${tone(approached.change)}`}>{signedPct(approached.change)}</span>）
                  </span>
                  <span> {approachedText.hint}</span>
                </div>
              )}

              <div className="mt-3 space-y-3">
                <OutcomeCard label={`符合区间（${detail.result.matchedCount} 段）`} hint={ruleText(detail.result.streak, detail.result.direction, detail.result.move, detail.result.moveTolerance)} outcome={detail.result.matched} />
                <p className="text-[11.5px] leading-relaxed text-ink-4">
                  图上按时间从近到远展示 <span className="num">{segments.length}</span> 段彼此不重叠的区间，供对照「规则出现后的走法」；
                  全历史基准是同一标的每一个能看满 <span className="num">{detail.result.horizon}</span> 个交易日的交易日，不看走势。
                </p>
              </div>

              <div className="mt-4 rounded-card border border-line bg-bg-sunk/40 px-4 py-3">
                <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[12.5px] leading-[1.7] text-ink-3">
                  <span>
                    对照全历史基准 · 后市上涨 <span className="num text-ink-2">{pct(detail.result.baseline.upProbability)}</span>
                    <span className="text-ink-4">（全部 <span className="num">{detail.result.baseline.count}</span> 个交易日，不看走势）</span>
                  </span>
                  <span className="sm:ml-auto">
                    符合区间相对基准{" "}
                    <span className={`num ${tone(detail.result.matched.upProbability - detail.result.baseline.upProbability)}`}>
                      {excessText(detail.result.matched.upProbability - detail.result.baseline.upProbability)}
                    </span>
                    {detail.result.matched.upProbability > detail.result.baseline.upProbability
                      ? "，比这只标的的常态更容易上涨"
                      : detail.result.matched.upProbability < detail.result.baseline.upProbability
                        ? "，并不比这只标的的常态更容易上涨"
                        : "，与这只标的的常态持平"}
                  </span>
                </div>
              </div>

              <div className="mt-4 flex gap-2 overflow-x-auto pb-1">
                {segments.map((segment, index) => (
                  <button
                    key={segment.windowStart}
                    type="button"
                    aria-pressed={index === picked}
                    onClick={() => setPicked(index)}
                    className={`inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-[12.5px] transition-colors ${index === picked ? "border-accent/35 bg-accent-soft text-accent" : "border-line-strong bg-surface text-ink-2 hover:border-ink-4 hover:text-ink"}`}
                  >
                    {segment.windowStart.slice(2)}~{segment.windowEnd.slice(2)}
                    {segment.forward !== null && <span className={`num ${tone(segment.forward)}`}>{signedPct(segment.forward)}</span>}
                  </button>
                ))}
              </div>
              <div className="mt-2 h-[320px] w-full sm:h-[380px]" role="img" aria-label={`${detail.instrument.name} 规则区间 ${active.windowStart} ~ ${active.windowEnd}`}>
                <AnalogChart segment={active} />
              </div>
              <p className="mt-2 text-[11.5px] leading-relaxed text-ink-4">
                区间 {active.windowStart} ~ {active.windowEnd}；深色阴影是「规则窗口」，之后一截阴影是窗口之后 {detail.result.horizon} 个交易日
                {active.forward !== null ? `（${signedPct(active.forward)}）` : ""}；前后留了若干交易日当上下文。
              </p>
            </>
          ) : (
            <Notice>这只标的历史里没有符合该规则的区间。</Notice>
          )}
        </section>
      )}
    </div>
  );
}

/** 回测视图：默认展示每日自动回测的快照与历史轨迹，另留一个可换口径的手动回测入口。 */
function BacktestView() {
  // 每日自动回测：打开页面就读最近若干天的快照，不必手动触发。
  const [runs, setRuns] = useState<BacktestRun[] | null>(null);
  const [runsFailed, setRunsFailed] = useState(false);
  // 手动回测：换成别的口径时跑一次（不落库），结果只在本次会话里看。
  const [days, setDays] = useState<number>(WINDOWS[0]);
  const [ahead, setAhead] = useState<number>(HORIZONS[0]);
  const [percent, setPercent] = useState<number>(DEFAULT_PERCENT);
  const [tolerance, setTolerance] = useState<number>(DEFAULT_TOLERANCE);
  const [result, setResult] = useState<BacktestResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/analogs/backtests", { signal: controller.signal })
      .then((res) => (res.ok ? (res.json() as Promise<BacktestRunsResponse>) : Promise.reject(new Error("api"))))
      .then((body) => setRuns(body.runs))
      .catch(() => {
        if (!controller.signal.aborted) setRunsFailed(true);
      });
    return () => controller.abort();
  }, []);

  const run = () => {
    setLoading(true);
    setFailed(false);
    fetch(`/api/analogs/backtest?n=${days}&h=${ahead}&p=${percent}&t=${tolerance}`)
      .then((res) => (res.ok ? (res.json() as Promise<BacktestResponse>) : Promise.reject(new Error("api"))))
      .then((body) => {
        setResult(body);
        setLoading(false);
      })
      .catch(() => {
        setFailed(true);
        setLoading(false);
      });
  };

  const latest = runs?.[0] ?? null;
  const rows = result ? [...result.daily].slice(-BACKTEST_ROWS).reverse() : [];

  return (
    <div className="mt-4">
      <section className="rounded-card border border-line bg-surface p-4 sm:p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-[13px] font-semibold text-ink-2">每日自动回测</h3>
          {latest && (
            <span className="text-[11.5px] text-ink-4">
              最近一次 <span className="num">{latest.date}</span>（北京日）
            </span>
          )}
        </div>
        <p className="mt-2 text-[12px] leading-[1.75] text-ink-4">
          每个交易日收盘后（北京时间清晨）自动按固定口径回测一次并落库；这一栏直接读最近的结果与历史轨迹，不用手动触发。
        </p>
        {runsFailed ? (
          <Notice kind="error">读取自动回测结果失败，请稍后重试。</Notice>
        ) : !runs ? (
          <Notice>正在读取…</Notice>
        ) : !latest ? (
          <Notice>还没有自动回测结果：等收盘后的定时任务跑过一次，这里就会出现。</Notice>
        ) : (
          <>
            <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-3">
              <Stat label="入选次数" value={`${latest.hits} / ${latest.picks}`} />
              <Stat label="有信号的交易日" value={`${latest.days} 天`} />
              <Stat label="覆盖标的" value={`${latest.instruments} 只`} />
            </div>
            <RateCompare matchedRate={latest.matchedRate} rate={latest.rate} baseline={latest.baseline} picks={latest.picks} />
            <p className="mt-3 text-[12px] leading-[1.75] text-ink-4">
              最近一次口径：观察 <span className="num">{latest.window}</span> 日、往后看 <span className="num">{latest.horizon}</span> 日、上涨比例 ≥{" "}
              <span className="num">{latest.percent}%</span>、涨跌幅容差 ±<span className="num">{latest.tolerance}</span> 个百分点、相似区间样本 ≥{" "}
              <span className="num">{latest.minMatches}</span> 段
              {latest.start && latest.end ? <>，区间 <span className="num">{latest.start}</span> ~ <span className="num">{latest.end}</span></> : null}。
            </p>
            <section className="mt-4 rounded-card border border-line bg-bg-sunk/40">
              <div className="flex items-baseline justify-between border-b border-line-soft px-4 py-3">
                <h3 className="text-[13px] font-semibold text-ink-2">历史轨迹</h3>
                <span className="text-[11.5px] text-ink-4">每天一行，共 {runs.length} 天</span>
              </div>
              <div className="max-h-[26rem] overflow-y-auto">
                <table className="w-full text-right">
                  <thead className="sticky top-0 bg-bg-sunk/40">
                    <tr className="text-[11.5px] text-ink-4">
                      <th className="px-4 py-2 text-left font-normal">运行日</th>
                      <th className="px-3 py-2 font-normal">标的</th>
                      <th className="px-3 py-2 font-normal">入选 / 上涨</th>
                      <th className="px-3 py-2 font-normal">样本内</th>
                      <th className="px-3 py-2 font-normal">准确率</th>
                      <th className="px-4 py-2 font-normal">基准</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line-soft">
                    {runs.map((row) => (
                      <tr key={row.date} className="text-[12.5px]">
                        <td className="num px-4 py-1.5 text-left text-ink-2">{row.date}</td>
                        <td className="num px-3 py-1.5 text-ink-3">{row.instruments}</td>
                        <td className="num px-3 py-1.5 text-ink-3">{row.picks} / {row.hits}</td>
                        <td className="num px-3 py-1.5 text-ink-4">{row.matchedRate === null ? "—" : pct(row.matchedRate)}</td>
                        <td className={`num px-3 py-1.5 font-medium ${row.rate >= 0.5 ? "text-hot" : "text-ok"}`}>{pct(row.rate)}</td>
                        <td className="num px-4 py-1.5 text-ink-4">{row.baseline === null ? "—" : pct(row.baseline)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        )}
      </section>

      <section className="mt-5 rounded-card border border-line bg-surface p-4 sm:p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-[13px] font-semibold text-ink-2">自定义口径回测</h3>
          <span className="text-[11.5px] text-ink-4">换参数随时跑一次，不落库</span>
        </div>
        <div className="mt-3">
          <Params days={days} ahead={ahead} percent={percent} tolerance={tolerance} onDays={setDays} onAhead={setAhead} onPercent={setPercent} onTolerance={setTolerance} />
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
          <button
            type="button"
            disabled={loading}
            onClick={run}
            className="inline-flex h-11 items-center rounded-full bg-accent px-5 text-[14px] font-medium text-white outline-none transition-opacity hover:opacity-90 disabled:opacity-50 lg:h-8 lg:text-[12.5px]"
          >
            {loading ? "回测中…" : "开始回测"}
          </button>
          <span className="text-[11.5px] text-ink-4">逐日只用到当天为止的历史筛标的，再看它们之后 {ahead} 个交易日是否收涨；不含未来信息。</span>
        </div>
      </section>

      {failed ? (
        <Notice kind="error">回测失败，请稍后重试。</Notice>
      ) : result ? (
        result.picks === 0 ? (
          <Notice>这套参数在历史里没有筛出过标的，调低比例或换一组窗口参数再试。</Notice>
        ) : (
          <>
            <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-3">
              <Stat label="入选次数" value={`${result.hits} / ${result.picks}`} />
              <Stat label="有信号的交易日" value={`${result.days} 天`} />
              <Stat label="平均后续涨跌" value={signedPct(result.meanForward)} tone={tone(result.meanForward)} />
            </div>
            <RateCompare matchedRate={result.matchedRate} rate={result.rate} baseline={result.baseline} picks={result.picks} />
            <p className="mt-3 text-[12px] leading-[1.75] text-ink-4">
              口径：观察 <span className="num">{result.window}</span> 日、往后看 <span className="num">{result.horizon}</span> 日、上涨比例 ≥{" "}
              <span className="num">{result.percent}%</span>、涨跌幅容差 ±<span className="num">{result.tolerance}</span> 个百分点、相似区间样本 ≥{" "}
              <span className="num">{result.minMatches}</span> 段；覆盖 <span className="num">{result.instruments}</span> 只标的
              {result.start && result.end ? <>，区间 <span className="num">{result.start}</span> ~ <span className="num">{result.end}</span></> : null}。
              准确率 = 入选后收涨的次数 ÷ 全部入选次数；同一天多只标的各计一次。
            </p>
            <section className="mt-4 rounded-card border border-line bg-surface">
              <div className="flex items-baseline justify-between border-b border-line-soft px-4 py-3">
                <h3 className="text-[13px] font-semibold text-ink-2">逐日明细</h3>
                <span className="text-[11.5px] text-ink-4">共 {result.days} 个交易日，显示最近 {rows.length} 个</span>
              </div>
              <div className="max-h-[26rem] overflow-y-auto">
                <table className="w-full text-right">
                  <thead className="sticky top-0 bg-surface">
                    <tr className="text-[11.5px] text-ink-4">
                      <th className="px-4 py-2 text-left font-normal">交易日</th>
                      <th className="px-3 py-2 font-normal">入选</th>
                      <th className="px-3 py-2 font-normal">上涨</th>
                      <th className="px-3 py-2 font-normal">准确率</th>
                      <th className="px-4 py-2 font-normal">平均后续涨跌</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line-soft">
                    {rows.map((row) => (
                      <tr key={row.date} className="text-[12.5px]">
                        <td className="num px-4 py-1.5 text-left text-ink-2">{row.date}</td>
                        <td className="num px-3 py-1.5 text-ink-3">{row.picks}</td>
                        <td className="num px-3 py-1.5 text-ink-3">{row.hits}</td>
                        <td className={`num px-3 py-1.5 font-medium ${row.rate >= 0.5 ? "text-hot" : "text-ok"}`}>{pct(row.rate)}</td>
                        <td className={`num px-4 py-1.5 ${tone(row.meanForward)}`}>{signedPct(row.meanForward)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        )
      ) : null}
    </div>
  );
}

export default function AnalogsPage() {
  const [mode, setMode] = useState<"trend" | "screen" | "rule" | "backtest">("trend");
  const [code, setCode] = useState("");

  return (
    <div className="mx-auto max-w-[var(--page-max-reading)] pb-14">
      <PhoneBar title="以史为鉴" large sub="找历史上相似的走势区间，看它后面怎么走" />
      <header className="hidden pb-5 pt-1 lg:block">
        <Kicker>知识库 · 以史为鉴</Kicker>
        <h1 data-page-title="" className="mt-3 text-[26px] font-bold leading-[1.3] tracking-[-0.01em] text-ink">
          以史为鉴
        </h1>
        <p className="mt-2 max-w-[52em] text-[13.5px] leading-[1.8] text-ink-3">
          把某只标的最近 3 / 5 / 7 个交易日的每日涨跌当模板，在它自己的历史里找出每一天涨跌方向一致、涨跌幅也接近（在容差内）的若干区间，
          统计这些区间之后 1 / 3 个交易日的涨跌。同一套口径还能筛选全部达标标的（相似区间样本至少 3 段）、并按日回测这套参数的历史准确率；
          收盘后每天自动回测一次并留档，打开回测页即可看到轨迹。另有固定规则口径：直接按「连跌 / 连涨 N 日、累计幅度可限定」这类条件
          扫全部标的的历史，只保留历史上涨概率达标（阈值可设）的标的，按「符合后上涨概率 − 无条件基准」的超额排序，看哪只标的更贴合这条规则。纯粹从价格数据出发，只是历史样本的统计，不是预测。
        </p>
      </header>

      <div className="mt-4">
        <PillTabs
          layoutId="analog-mode"
          size="sm"
          items={[
            { key: "trend", label: "走势" },
            { key: "screen", label: "筛选" },
            { key: "rule", label: "规则" },
            { key: "backtest", label: "回测" },
          ]}
          active={mode}
          onSelect={(key) => setMode(key as "trend" | "screen" | "rule" | "backtest")}
        />
      </div>

      {mode === "trend" ? (
        <TrendView code={code} onCode={setCode} />
      ) : mode === "screen" ? (
        <ScreenView
          onPick={(next) => {
            setCode(next);
            setMode("trend");
          }}
        />
      ) : mode === "rule" ? (
        <RuleView />
      ) : (
        <BacktestView />
      )}

      <Disclaimer />
    </div>
  );
}
