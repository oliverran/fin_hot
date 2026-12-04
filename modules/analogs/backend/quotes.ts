// 本模块自抓的日线来源：腾讯证券的公开日线接口 → analogs_quotes。
// A 股宽基走 fqkline（sh000016），美股个股走 usfqkline（usAAPL.OQ）；两者返回的行都是
// [日期, 开, 收, 高, 低, 成交量]，所以解析与翻页共用一套。日常增量只给起始日期（右端是今天），
// 往回翻页才给结束日期。落库带开高低收：以史为鉴按这些区间画 K 线（见 backend/series.ts 与 web 的图）。
import { sql } from "@aihot/backend/db";
import { guardedFetch, requireOk } from "@aihot/backend/lib/http-fetch";
import { SELF_FETCHED, type Instrument, type Market } from "../universe.ts";

const ENDPOINTS: Record<Market, string> = {
  cn: "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get",
  us: "https://web.ifzq.gtimg.cn/appstock/app/usfqkline/get",
};
/** 接口单次能回的最大条数，再多会返回 param error。 */
const PAGE = 640;
/** 各市场最早的数据：A 股宽基在 1990 年代，美股个股在 2007-03（也挡住接口异常时的死循环）。 */
const EARLIEST: Record<Market, string> = { cn: "1990-01-01", us: "2007-01-01" };
const SOURCE = "tencent-analogs";

export interface QuoteBar { date: string; open: number; close: number; high: number; low: number }

type FetchBars = (instrument: Instrument, opts: { start?: string; end?: string; count: number }) => Promise<QuoteBar[]>;

/** 一天前，用来把翻页的区间往前挪。 */
function dayBefore(date: string): string {
  const at = new Date(`${date}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() - 1);
  return at.toISOString().slice(0, 10);
}

/** 腾讯的响应 → 日线数组；结构损坏整页报错（避免过滤后误判为历史末页），价格非正只跳过。 */
export function parseQuoteBars(payload: unknown, code: string): QuoteBar[] {
  const day = (payload as { data?: Record<string, { day?: unknown; qfqday?: unknown }> } | null)?.data?.[code];
  const rows = day?.qfqday ?? day?.day;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row) => {
    // 每一行是 [日期, 开, 收, 高, 低, 成交量]。
    if (!Array.isArray(row) || row.length < 5) throw new Error(`Invalid analog quote row for ${code}`);
    const [date, open, close, high, low] = row as string[];
    const at = new Date(`${date}T00:00:00Z`);
    // 日期格式或日历合法性坏掉 → 整页报错，否则会被当成空页停止翻页。
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date)) || !Number.isFinite(at.getTime()) || at.toISOString().slice(0, 10) !== date) {
      throw new Error(`Invalid analog quote bar for ${code} at ${String(date)}`);
    }
    const o = Number(open), c = Number(close), h = Number(high), l = Number(low);
    // 前复权价非正（送转/拆股后早期价格穿透到零或负）只跳过这一行，不阻塞其余数据。
    if (![o, c, h, l].every((value) => Number.isFinite(value) && value > 0)) return [];
    // 偶有一根日线的高低点越过开盘收盘；把高低钳到开收之外，保住整页。
    return [{ date, open: o, close: c, high: Math.max(o, c, h), low: Math.min(o, c, l) }];
  });
}

/** 取一页日线。区间为空时接口回空数组；返回码不为 0 时抛错。 */
export async function fetchQuoteBars(
  instrument: Instrument,
  opts: { start?: string; end?: string; count: number },
  endpoint?: string,
): Promise<QuoteBar[]> {
  const code = instrument.tencent!;
  const param = `${code},day,${opts.start ?? ""},${opts.end ?? ""},${opts.count},qfq`;
  const res = requireOk(await guardedFetch(`${endpoint ?? ENDPOINTS[instrument.market]}?param=${param}`, { timeoutMs: 30_000 }), `analogs quotes ${code}`);
  const payload = JSON.parse(res.text()) as { code?: number; msg?: string };
  if (payload.code !== 0) throw new Error(`tencent quotes ${code}: ${payload.msg || "unexpected response"}`);
  return parseQuoteBars(payload, code);
}

/** 首次补齐一只标的的全部历史：先取最近一页（不给结束日期，右端是今天），再带着结束日期往前翻。 */
export async function backfillQuoteBars(instrument: Instrument, fetchBars: FetchBars = fetchQuoteBars): Promise<QuoteBar[]> {
  const earliest = EARLIEST[instrument.market];
  const all: QuoteBar[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await fetchBars(instrument, cursor ? { end: cursor, count: PAGE } : { start: earliest, count: PAGE });
    if (page.length === 0) break;
    if (cursor && page.some((bar) => bar.date > cursor!)) throw new Error(`Analog quote pagination did not advance for ${instrument.code}`);
    all.push(...page);
    if (page.length < PAGE) break;
    // 接口的行序不保证：取这一页里最早的那天，再往前一天当作下一页的区间右端。
    const oldest = page.reduce((min, bar) => (bar.date < min ? bar.date : min), page[0]!.date);
    cursor = dayBefore(oldest);
    if (cursor <= earliest) break;
  }
  return [...new Map(all.map((bar) => [bar.date, bar])).values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** 库里这只标的最后一个交易日，以及还缺开高低收的老行条数。 */
async function state(code: string): Promise<{ last: string | null; legacy: number }> {
  const [row] = await sql<{ last: string | null; legacy: number }[]>`
    SELECT to_char(max(trade_date), 'YYYY-MM-DD') AS last, count(*) FILTER (WHERE open IS NULL)::int AS legacy
    FROM analogs_quotes WHERE code = ${code}`;
  return { last: row?.last ?? null, legacy: row?.legacy ?? 0 };
}

/** 写库：同一 (代码, 交易日) 只留一份，重跑或接口事后修正都以最新一次为准。 */
async function storeBars(code: string, bars: readonly QuoteBar[]): Promise<number> {
  if (bars.length === 0) return 0;
  await sql.begin(async (tx) => {
    for (let i = 0; i < bars.length; i += 500) {
      const rows = bars.slice(i, i + 500).map((bar) => ({
        code, trade_date: bar.date, open: bar.open, close: bar.close, high: bar.high, low: bar.low, source: SOURCE,
      }));
      await tx`INSERT INTO analogs_quotes ${tx(rows)}
        ON CONFLICT (code, trade_date) DO UPDATE SET open = EXCLUDED.open, close = EXCLUDED.close,
          high = EXCLUDED.high, low = EXCLUDED.low, source = EXCLUDED.source, fetched_at = now()`;
    }
  });
  return bars.length;
}

/**
 * 刷新一只标的：库里没有、或存量行还缺开高低收（本模块补这几列之前的老行）就从最早补起，
 * 否则从上次那天起再取一页；一次增量取满一页说明这段时间缺口较大，重走一遍翻页补齐。
 */
export async function refreshInstrument(instrument: Instrument, fetchBars: FetchBars = fetchQuoteBars): Promise<{ code: string; bars: number; last: string | null }> {
  const { last, legacy } = await state(instrument.code);
  const fresh = last !== null && legacy === 0;
  let bars = fresh ? await fetchBars(instrument, { start: last!, count: PAGE }) : await backfillQuoteBars(instrument, fetchBars);
  if (fresh && bars.length >= PAGE) bars = await backfillQuoteBars(instrument, fetchBars);
  return { code: instrument.code, bars: await storeBars(instrument.code, bars), last: (await state(instrument.code)).last };
}

/** 全部自抓标的刷新一遍：worker 在收盘后跑，按顺序一只一只补。 */
export async function refreshAll(fetchBars: FetchBars = fetchQuoteBars): Promise<Array<{ code: string; bars: number; last: string | null }>> {
  const out: Array<{ code: string; bars: number; last: string | null }> = [];
  for (const instrument of SELF_FETCHED) out.push(await refreshInstrument(instrument, fetchBars));
  return out;
}

export interface CoverageRow {
  code: string;
  name: string;
  tencent: string;
  days: number;
  first: string | null;
  last: string | null;
}

/** 自抓日线在本模块库里的覆盖情况（后台页）。 */
export async function coverage(): Promise<{ updatedAt: string | null; stocks: CoverageRow[] }> {
  const rows = await sql<Array<{ code: string; days: number; first: string | null; last: string | null; at: Date | null }>>`
    SELECT code, count(*)::int AS days, to_char(min(trade_date), 'YYYY-MM-DD') AS first,
           to_char(max(trade_date), 'YYYY-MM-DD') AS last, max(fetched_at) AS at
    FROM analogs_quotes GROUP BY code`;
  const byCode = new Map(rows.map((row) => [row.code, row]));
  const stocks = SELF_FETCHED.map((instrument) => {
    const row = byCode.get(instrument.code);
    return {
      code: instrument.code, name: instrument.name, tencent: instrument.tencent!,
      days: row?.days ?? 0, first: row?.first ?? null, last: row?.last ?? null,
    };
  });
  const updatedAt = rows.reduce<Date | null>((max, row) => (row.at && (!max || row.at > max) ? row.at : max), null);
  return { updatedAt: updatedAt ? updatedAt.toISOString() : null, stocks };
}
