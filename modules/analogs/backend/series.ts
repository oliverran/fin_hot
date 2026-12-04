// 以史为鉴的读数：把一只标的的日线统一成按交易日升序的 {date, close, open?, high?, low?}。
// A 股（指数与个股）走编年史已同步的 chronicle_quotes；美股宽基与板块指数读 historyofmarket 数据集（只有收盘价）；
// 本模块自抓的标的（美股个股、部分 A 股宽基）走 analogs_quotes（由 quotes.ts 抓取，带开高低收）。
// 各来源的收盘价都是前复权口径，形态比对只看相对走势，不受分红送转影响。
import { readFile } from "node:fs/promises";
import path from "node:path";
import { REPO_ROOT, config } from "@aihot/backend/config";
import { sql } from "@aihot/backend/db";
import type { Instrument } from "../universe.ts";

export interface Bar {
  date: string;
  close: number;
  /** 开高低收：能取到的来源都带上，用来画 K 线；缺了就只有收盘价。 */
  open?: number;
  high?: number;
  low?: number;
}

/** 美股指数 → historyofmarket 数据集里的文件、取值字段与序列键（多数是 series，七巨头是 indexSeries）。 */
const US_INDEX_FILES: Record<string, { file: string; field: "close" | "value"; key?: string }> = {
  "us-sp500": { file: "sp500/price.json", field: "close" },
  "us-nasdaq": { file: "nasdaq/composite.json", field: "value" },
  "us-ndx": { file: "ndx/daily.json", field: "value" },
  "us-sox": { file: "semi/price.json", field: "close" },
  "us-xlk": { file: "xlk/price.json", field: "close" },
  "us-xlf": { file: "fin/price.json", field: "close" },
  "us-xlp": { file: "consumer/xlp-price.json", field: "close" },
  "us-xly": { file: "consumer/xly-price.json", field: "close" },
  "us-mag7": { file: "mag7/index.json", field: "value", key: "indexSeries" },
};

/** 一只标的按交易日升序的日线；取不到数据时是空数组。 */
export async function loadSeries(instrument: Instrument): Promise<Bar[]> {
  if (instrument.tencent) return await quoteBars(instrument.code);
  if (instrument.market === "us" && instrument.kind === "index") return await usIndexBars(instrument.code);
  return await cnBars(instrument.code);
}

/** A 股指数与个股：编年史已同步进 chronicle_quotes，带开高低收。 */
async function cnBars(code: string): Promise<Bar[]> {
  return await sql<Bar[]>`
    SELECT to_char(trade_date, 'YYYY-MM-DD') AS date, close::float8 AS close,
           open::float8 AS open, high::float8 AS high, low::float8 AS low
    FROM chronicle_quotes WHERE code = ${code} ORDER BY trade_date`;
}

/** 本模块自抓的标的：analogs_quotes（见 quotes.ts），带开高低收。 */
async function quoteBars(code: string): Promise<Bar[]> {
  return await sql<Bar[]>`
    SELECT to_char(trade_date, 'YYYY-MM-DD') AS date, close::float8 AS close,
           open::float8 AS open, high::float8 AS high, low::float8 AS low
    FROM analogs_quotes WHERE code = ${code} ORDER BY trade_date`;
}

/** 美股指数：读 historyofmarket 数据集里的序列（先回源副本，没有才退回随包快照）；只有收盘价。 */
async function usIndexBars(code: string): Promise<Bar[]> {
  const spec = US_INDEX_FILES[code];
  if (!spec) return [];
  const fresh = path.join(config.dataDir, "chronicle", "us-market", "api", spec.file);
  const shipped = path.join(REPO_ROOT, "historyofmarket", "server", "cache", "api", spec.file);
  try {
    const raw = JSON.parse(await readFile(fresh, "utf8").catch(() => readFile(shipped, "utf8"))) as Record<string, unknown>;
    const rows = raw[spec.key ?? "series"];
    if (!Array.isArray(rows)) return [];
    return (rows as Array<Record<string, unknown>>).flatMap((row) => {
      const value = Number(row[spec.field]);
      return typeof row.date === "string" && Number.isFinite(value) && value > 0 ? [{ date: row.date, close: value }] : [];
    });
  } catch {
    return [];
  }
}
