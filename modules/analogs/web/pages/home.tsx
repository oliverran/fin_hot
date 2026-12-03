// 以史为鉴页：把某只标的最近 N 个交易日的走势当模板，在它自己的历史里找出同样 N 日走势最像的若干区间，
// 统计这些区间之后 H 个交易日收涨的比例，并与「全历史无条件基准」并列展示。
// 数据来自 /api/analogs（纯收盘价计算，不涉及模型与资讯），打开这一页不触发任何模型调用。
// 结果只是历史样本的描述性统计，不是对未来涨跌的预测，样本量偏小时尤其不可外推。
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { PhoneBar } from "@aihot/web/components/shell/PhoneBar";
import type { Screen } from "@aihot/web/components/shell/screens";
import { Select } from "@aihot/web/components/ui/Controls";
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

interface AnalogResponse { instrument: Instrument; result: AnalogResult | null }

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

/** 一组后续表现：上涨比例、样本量与均值中位。 */
function OutcomeCard({ label, hint, outcome, accent = false }: { label: string; hint: string; outcome: Outcome; accent?: boolean }) {
  return (
    <div className={`rounded-card border p-4 ${accent ? "border-accent/30 bg-accent-soft/40" : "border-line bg-bg-sunk/40"}`}>
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-[13px] font-semibold text-ink-2">{label}</h3>
        <span className="text-[11.5px] text-ink-4">{hint}</span>
      </div>
      <div className="mt-2 flex items-baseline gap-1.5">
        <span className="num text-[30px] font-bold leading-none text-ink">{pct(outcome.upProbability)}</span>
        <span className="text-[12.5px] text-ink-3">后市上涨</span>
      </div>
      <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-line-soft" aria-hidden="true">
        <div className={`h-full rounded-full ${accent ? "bg-accent" : "bg-ink-4"}`} style={{ width: `${Math.round(outcome.upProbability * 100)}%` }} />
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
        它是历史样本的描述性统计，<strong className="font-semibold text-ink-3">不是对未来涨跌的预测</strong>。样本量偏小、历史区间相互重叠、市场结构变化都会让比例失真，请务必与「全历史基准」对照着看。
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

  const groups = useMemo(() => {
    const order = [
      { key: "cn-index", label: "A 股指数", test: (i: Instrument) => i.market === "cn" && i.kind === "index" },
      { key: "cn-stock", label: "A 股个股", test: (i: Instrument) => i.market === "cn" && i.kind === "stock" },
      { key: "us-index", label: "美股指数", test: (i: Instrument) => i.market === "us" && i.kind === "index" },
      { key: "us-stock", label: "美股个股", test: (i: Instrument) => i.market === "us" && i.kind === "stock" },
    ];
    return order.map((group) => ({ ...group, items: instruments.filter(group.test) })).filter((group) => group.items.length > 0);
  }, [instruments]);

  const result = data?.result ?? null;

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
  } else if (!result) {
    body = <Notice>这只标的的历史样本不足以放进一个完整的对比窗口，换个标的或窗口再试。</Notice>;
  } else {
    body = (
      <>
        <section className="mt-4 rounded-card border border-line bg-surface p-4 sm:p-5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-3">
            <span className="text-[13px] text-ink-3">标的</span>
            <Select className="min-w-[11rem]" value={code} onChange={(event) => setCode(event.target.value)} aria-label="选择标的">
              {groups.map((group) => (
                <optgroup key={group.key} label={group.label}>
                  {group.items.map((item) => (
                    <option key={item.code} value={item.code}>
                      {item.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </Select>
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

        <section className="mt-4 grid gap-3 sm:grid-cols-2">
          <OutcomeCard
            label={`相似区间（${result.matches.length} 段）`}
            hint="按形态相似度挑出"
            outcome={result.matched}
            accent
          />
          <OutcomeCard
            label="全历史基准"
            hint={`全部 ${result.baseline.count} 个交易日`}
            outcome={result.baseline}
          />
        </section>

        <p className="mt-4 text-[12.5px] leading-[1.75] text-ink-4">
          相似区间是历史上和当前最近 {result.window} 日走势最像的 {result.matches.length} 段（彼此至少间隔{" "}
          {result.window + result.horizon} 个交易日，避免同一段行情被重复计数）；基准是历史上每一个能看满 {result.horizon} 日的交易日。
          两者都只是「之后 {result.horizon} 日上涨」的比例。
        </p>

        <section className="mt-6">
          <h3 className="border-b border-line pb-2.5 text-[14px] font-bold text-ink">相似的历史区间</h3>
          <ul className="divide-y divide-line-soft">
            {result.matches.map((match, index) => (
              <li key={match.date} className="flex items-center gap-3 py-2.5">
                <span className="num w-5 shrink-0 text-[12px] text-ink-4">{index + 1}</span>
                <span className="num min-w-0 flex-1 truncate text-[13px] text-ink-2">
                  {match.start} ~ {match.date}
                </span>
                <span className="num shrink-0 text-[12.5px] text-ink-3">相关 {match.correlation.toFixed(2)}</span>
                <span className={`num w-16 shrink-0 text-right text-[13px] font-medium ${tone(match.forward)}`}>{signedPct(match.forward)}</span>
              </li>
            ))}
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
          把某只标的最近 3 / 5 / 7 个交易日的走势当模板，在它自己的历史里找出走势最像的若干区间，统计这些区间之后 1 / 3 个交易日的涨跌。
          纯粹从价格数据出发，与「全历史基准」并列对照；只是历史样本的统计，不是预测。
        </p>
      </header>
      {body}
    </div>
  );
}
