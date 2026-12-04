// 以史为鉴页：把某只标的最近 N 个交易日的走势当模板，在它自己的历史里找出同样 N 日走势最像的若干区间，
// 统计这些区间之后 H 个交易日收涨的比例，并把当前窗口与各历史区间画成对照图。
// 数据来自 /api/analogs（纯价格计算，不涉及模型与资讯），打开这一页不触发任何模型调用。
// 结果只是历史样本的描述性统计，不是对未来涨跌的预测；「全历史基准」收在按需展开的对照里，样本量偏小时尤其不可外推。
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

interface Instrument { code: string; name: string; market: "cn" | "us"; kind: "index" | "stock" }

/** 一个历史匹配区间：区间末日起往后看 H 日的表现。 */
interface Match {
  /** 区间最后一个交易日（也是往后看的起点）。 */
  date: string;
  /** 区间第一个交易日。 */
  start: string;
  /** 与当前走势的皮尔逊相关系数（-1..1）。 */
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
  matches: Match[];
  matched: Outcome;
  baseline: Outcome;
}

/** 画图用的日线切片：当前窗口与各相似区间（与 result.matches 同序）。 */
interface AnalogChartData { candle: boolean; current: ChartSegment; matches: ChartSegment[] }

interface AnalogResponse { instrument: Instrument; result: AnalogResult | null; chart: AnalogChartData | null }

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
        （historyofmarket.com，数据 CC BY 4.0）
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
        这里只用历史收盘价：拿最近 N 个交易日的走势，在历史上找出最像的若干区间，数一数它们之后 H 个交易日是涨是跌。相似度用皮尔逊相关系数衡量，比的是涨跌节奏，与价位高低和波动幅度无关。
      </p>
      <p className="mt-2">
        它是历史样本的描述性统计，<strong className="font-semibold text-ink-3">不是对未来涨跌的预测</strong>。样本量偏小、历史区间相互重叠、市场结构变化都会让比例失真，请务必展开「全历史基准」对照着看。
      </p>
      <p className="mt-2">股市有风险，投资需谨慎。</p>
    </section>
  );
}

export default function AnalogsPage() {
  const [instruments, setInstruments] = useState<Instrument[]>([]);
  const [listReady, setListReady] = useState(false);
  const [listFailed, setListFailed] = useState(false);
  const [code, setCode] = useState("");
  const [days, setDays] = useState<number>(WINDOWS[0]);
  const [ahead, setAhead] = useState<number>(HORIZONS[0]);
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
        setCode((current) => current || body.instruments[0]?.code || "");
        setListReady(true);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setListFailed(true);
          setListReady(true);
        }
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!code) return;
    const controller = new AbortController();
    setLoaded(false);
    setFailed(false);
    fetch(`/api/analogs?code=${encodeURIComponent(code)}&n=${days}&h=${ahead}`, { signal: controller.signal })
      .then((res) => (res.ok ? (res.json() as Promise<AnalogResponse>) : Promise.reject(new Error("api"))))
      .then((body) => {
        setData(body);
        setLoaded(true);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [code, days, ahead]);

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
            <InstrumentPicker instruments={instruments} value={code} onChange={setCode} />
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
            <span className={`num font-medium ${tone(result.current)}`}>{signedPct(result.current)}</span>；历史样本自{" "}
            <span className="num">{result.historyStart}</span> 起，共 <span className="num">{result.historyDays}</span> 个交易日。
          </p>
          <SourceLine instrument={data.instrument} asOf={result.asOf} />
        </section>

        <section className="mt-4 space-y-3">
          <OutcomeCard label={`相似区间（${result.matches.length} 段）`} hint="按形态相似度挑出" outcome={result.matched} />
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
            <span className="text-[11.5px] text-ink-4">{chart.candle ? "日 K 线（前复权）" : "收盘价走势"}</span>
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
            <AnalogChart segment={active.segment} candle={chart.candle} />
          </div>
          <p className="mt-2 text-[11.5px] leading-relaxed text-ink-4">
            {active.key === "current"
              ? `当前窗口：最近 ${result.window} 个交易日（${result.windowStart} ~ ${result.asOf}）。`
              : `相似区间 ${active.segment.windowStart} ~ ${active.segment.windowEnd}，相关 ${(active.segment.correlation ?? 0).toFixed(2)}；之后 ${result.horizon} 个交易日${active.segment.forward !== null ? ` ${signedPct(active.segment.forward)}` : ""}。`}
            深色阴影是「相似窗口」，历史区间的另一段阴影是窗口之后 {result.horizon} 日；前后留了若干交易日当上下文。
          </p>
        </section>

        <p className="mt-4 text-[12.5px] leading-[1.75] text-ink-4">
          相似区间是历史上和当前最近 {result.window} 日走势最像的 {result.matches.length} 段（彼此至少间隔{" "}
          {result.window + result.horizon} 个交易日，避免同一段行情被重复计数）；基准是历史上每一个能看满 {result.horizon} 日的交易日。
          两者都只是「之后 {result.horizon} 日上涨」的比例。
        </p>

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

        <Disclaimer />
      </>
    );
  }

  return (
    <div className="mx-auto max-w-[var(--page-max-reading)] pb-14">
      <PhoneBar title="以史为鉴" large sub="找历史上相似的走势区间，看它后面怎么走" />
      <header className="hidden pb-5 pt-1 lg:block">
        <Kicker>知识库 · 以史为鉴</Kicker>
        <h1 data-page-title="" className="mt-3 text-[26px] font-bold leading-[1.3] tracking-[-0.01em] text-ink">
          以史为鉴
        </h1>
        <p className="mt-2 max-w-[52em] text-[13.5px] leading-[1.8] text-ink-3">
          把某只标的最近 3 / 5 / 7 个交易日的走势当模板，在它自己的历史里找出走势最像的若干区间，统计这些区间之后 1 / 3 个交易日的涨跌，并把当前窗口与各历史区间画成对照图。
          纯粹从价格数据出发，只是历史样本的统计，不是预测。
        </p>
      </header>
      {body}
    </div>
  );
}
