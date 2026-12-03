// 美股个股的日线来源：腾讯证券的美股前复权接口（usfqkline）→ analogs_quotes。
// 接口参数是 `代码,周期,起始,结束,条数,复权`，返回 [起始, 结束] 区间内**最后** count 条；
// 只给起始不给结束时右端是今天，所以日常增量只给起始；往回翻页必须给结束日期。
// 历史最早约 2007-03（约 19 年），翻页到此为止。落库只留收盘价，形态比对由 series.ts 读出来做。
import { sql } from "@aihot/backend/db";
import { guardedFetch, requireOk } from "@aihot/backend/lib/http-fetch";
import { US_STOCKS, type Instrument } from "../universe.ts";

const ENDPOINT = "https://web.ifzq.gtimg.cn/appstock/app/usfqkline/get";
/** 接口单次能回的最大条数，再多会返回 param error。 */
const PAGE = 640;
/** 美股个股最早的数据在 2007-03，翻页到此为止（也挡住接口异常时的死循环）。 */
const EARLIEST = "2007-01-01";
const SOURCE = "tencent-us";

export interface UsBar { date: string; close: number }

type FetchBars = (tencentCode: string, opts: { start?: string; end?: string; count: number }) => Promise<UsBar[]>;

/** 一天前，用来把翻页的区间往前挪。 */
function dayBefore(date: string): string {
  const at = new Date(`${date}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() - 1);
  return at.toISOString().slice(0, 10);
}

/** 腾讯的响应 → 日线数组；结构损坏整页报错（避免过滤后误判为历史末页），收盘价非正只跳过。 */
export function parseUsBars(payload: unknown, code: string): UsBar[] {
  const day = (payload as { data?: Record<string, { day?: unknown; qfqday?: unknown }> } | null)?.data?.[code];
  const rows = day?.qfqday ?? day?.day;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row) => {
    // 每一行是 [日期, 开, 收, 高, 低, 成交量]。
    if (!Array.isArray(row) || row.length < 3) throw new Error(`Invalid us quote row for ${code}`);
    const [date, , close] = row as string[];
    const at = new Date(`${date}T00:00:00Z`);
    // 日期格式或日历合法性坏掉 → 整页报错，否则会被当成空页停止翻页。
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date)) || !Number.isFinite(at.getTime()) || at.toISOString().slice(0, 10) !== date) {
      throw new Error(`Invalid us quote bar for ${code} at ${String(date)}`);
    }
    // 前复权价非正（送转/拆股后早期价格穿透到零或负）只跳过这一行，不阻塞其余数据。
    const value = Number(close);
    if (!Number.isFinite(value) || value <= 0) return [];
    return [{ date: date!, close: value }];
  });
}

/** 取一页日线。区间为空时接口回空数组；返回码不为 0 时抛错。 */
export async function fetchUsBars(
  tencentCode: string,
  opts: { start?: string; end?: string; count: number },
  endpoint = ENDPOINT,
): Promise<UsBar[]> {
  const param = `${tencentCode},day,${opts.start ?? ""},${opts.end ?? ""},${opts.count},qfq`;
  const res = requireOk(await guardedFetch(`${endpoint}?param=${param}`, { timeoutMs: 30_000 }), `analogs us quotes ${tencentCode}`);
  const payload = JSON.parse(res.text()) as { code?: number; msg?: string };
  if (payload.code !== 0) throw new Error(`tencent us quotes ${tencentCode}: ${payload.msg || "unexpected response"}`);
  return parseUsBars(payload, tencentCode);
}

/** 首次补齐一只美股个股的全部历史：先取最近一页（不给结束日期，右端是今天），再带着结束日期往前翻。 */
export async function backfillUsBars(tencentCode: string, fetchBars: FetchBars = fetchUsBars): Promise<UsBar[]> {
  const all: UsBar[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await fetchBars(tencentCode, cursor ? { end: cursor, count: PAGE } : { start: EARLIEST, count: PAGE });
    if (page.length === 0) break;
    if (cursor && page.some((bar) => bar.date > cursor!)) throw new Error(`US quote pagination did not advance for ${tencentCode}`);
    all.push(...page);
    if (page.length < PAGE) break;
    // 接口的行序不保证：取这一页里最早的那天，再往前一天当作下一页的区间右端。
    const oldest = page.reduce((min, bar) => (bar.date < min ? bar.date : min), page[0]!.date);
    cursor = dayBefore(oldest);
    if (cursor <= EARLIEST) break;
  }
  return [...new Map(all.map((bar) => [bar.date, bar])).values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** 库里这只美股个股最后一个交易日；还没有数据时是 null。 */
async function lastDate(code: string): Promise<string | null> {
  const [row] = await sql<{ last: string | null }[]>`
    SELECT to_char(max(trade_date), 'YYYY-MM-DD') AS last FROM analogs_quotes WHERE code = ${code}`;
  return row?.last ?? null;
}

/** 写库：同一 (代码, 交易日) 只留一份，重跑或接口事后修正都以最新一次为准。 */
async function storeBars(code: string, bars: readonly UsBar[]): Promise<number> {
  if (bars.length === 0) return 0;
  await sql.begin(async (tx) => {
    for (let i = 0; i < bars.length; i += 500) {
      const rows = bars.slice(i, i + 500).map((bar) => ({ code, trade_date: bar.date, close: bar.close, source: SOURCE }));
      await tx`INSERT INTO analogs_quotes ${tx(rows)}
        ON CONFLICT (code, trade_date) DO UPDATE SET close = EXCLUDED.close, source = EXCLUDED.source, fetched_at = now()`;
    }
  });
  return bars.length;
}

/** 刷新一只美股个股：库里没有就从最早补起，有就从上次那天起再取一页。 */
export async function refreshUsStock(stock: Instrument, fetchBars: FetchBars = fetchUsBars): Promise<{ code: string; bars: number; last: string | null }> {
  const tencentCode = stock.tencent!;
  const last = await lastDate(stock.code);
  let bars = last ? await fetchBars(tencentCode, { start: last, count: PAGE }) : await backfillUsBars(tencentCode, fetchBars);
  // 一次增量取满一页说明这段时间缺口较大，重走一遍翻页补齐。
  if (last && bars.length >= PAGE) bars = await backfillUsBars(tencentCode, fetchBars);
  return { code: stock.code, bars: await storeBars(stock.code, bars), last: await lastDate(stock.code) };
}

/** 全部美股个股刷新一遍：worker 在美股收盘后跑，按顺序一只一只补。 */
export async function refreshUsStocks(fetchBars: FetchBars = fetchUsBars): Promise<Array<{ code: string; bars: number; last: string | null }>> {
  const out: Array<{ code: string; bars: number; last: string | null }> = [];
  for (const stock of US_STOCKS) out.push(await refreshUsStock(stock, fetchBars));
  return out;
}

export interface StockCoverage {
  code: string;
  name: string;
  tencent: string;
  days: number;
  first: string | null;
  last: string | null;
}

/** 美股个股日线在本模块库里的覆盖情况（后台页）。 */
export async function coverage(): Promise<{ updatedAt: string | null; stocks: StockCoverage[] }> {
  const rows = await sql<Array<{ code: string; days: number; first: string | null; last: string | null; at: Date | null }>>`
    SELECT code, count(*)::int AS days, to_char(min(trade_date), 'YYYY-MM-DD') AS first,
           to_char(max(trade_date), 'YYYY-MM-DD') AS last, max(fetched_at) AS at
    FROM analogs_quotes GROUP BY code`;
  const byCode = new Map(rows.map((row) => [row.code, row]));
  const stocks = US_STOCKS.map((stock) => {
    const row = byCode.get(stock.code);
    return {
      code: stock.code, name: stock.name, tencent: stock.tencent!,
      days: row?.days ?? 0, first: row?.first ?? null, last: row?.last ?? null,
    };
  });
  const updatedAt = rows.reduce<Date | null>((max, row) => (row.at && (!max || row.at > max) ? row.at : max), null);
  return { updatedAt: updatedAt ? updatedAt.toISOString() : null, stocks };
}
