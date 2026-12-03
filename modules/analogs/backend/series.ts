// 以史为鉴的读数：把一只标的的收盘序列统一成按交易日升序的 {date, close}。
// A 股（指数与个股）走编年史已同步的 chronicle_quotes；美股宽基指数读 historyofmarket 数据集；
// 美股个股走本模块自建的 analogs_quotes（由 us-stocks.ts 用腾讯接口抓取）。
// 三个来源的收盘价都是前复权口径，形态比对只看相对走势，不受分红送转影响。
import { readFile } from "node:fs/promises";
import path from "node:path";
import { REPO_ROOT, config } from "@aihot/backend/config";
import { sql } from "@aihot/backend/db";
import type { Instrument } from "../universe.ts";

export interface Bar { date: string; close: number }

/** 美股宽基指数 → historyofmarket 数据集里的文件与取值字段。 */
const US_INDEX_FILES: Record<string, { file: string; field: "close" | "value" }> = {
  "us-sp500": { file: "sp500/price.json", field: "close" },
  "us-nasdaq": { file: "nasdaq/composite.json", field: "value" },
  "us-ndx": { file: "ndx/daily.json", field: "value" },
};

/** 一只标的按交易日升序的收盘价；取不到数据时是空数组。 */
export async function loadSeries(instrument: Instrument): Promise<Bar[]> {
  if (instrument.kind === "index" && instrument.market === "us") return await usIndexBars(instrument.code);
  if (instrument.kind === "stock" && instrument.market === "us") return await stockBars(instrument.code);
  return await cnBars(instrument.code);
}

/** A 股（指数与个股）：编年史已同步进 chronicle_quotes。 */
async function cnBars(code: string): Promise<Bar[]> {
  return await sql<Bar[]>`
    SELECT to_char(trade_date, 'YYYY-MM-DD') AS date, close::float8 AS close
    FROM chronicle_quotes WHERE code = ${code} ORDER BY trade_date`;
}

/** 美股个股：本模块的 analogs_quotes（见 us-stocks.ts）。 */
async function stockBars(code: string): Promise<Bar[]> {
  return await sql<Bar[]>`
    SELECT to_char(trade_date, 'YYYY-MM-DD') AS date, close::float8 AS close
    FROM analogs_quotes WHERE code = ${code} ORDER BY trade_date`;
}

/** 美股宽基指数：读 historyofmarket 数据集里的序列（先回源副本，没有才退回随包快照）。 */
async function usIndexBars(code: string): Promise<Bar[]> {
  const spec = US_INDEX_FILES[code];
  if (!spec) return [];
  const fresh = path.join(config.dataDir, "chronicle", "us-market", "api", spec.file);
  const shipped = path.join(REPO_ROOT, "historyofmarket", "server", "cache", "api", spec.file);
  try {
    const raw = JSON.parse(await readFile(fresh, "utf8").catch(() => readFile(shipped, "utf8"))) as {
      series?: Array<Record<string, unknown>>;
    };
    return (raw.series ?? []).flatMap((row) => {
      const value = Number(row[spec.field]);
      return typeof row.date === "string" && Number.isFinite(value) && value > 0 ? [{ date: row.date, close: value }] : [];
    });
  } catch {
    return [];
  }
}
