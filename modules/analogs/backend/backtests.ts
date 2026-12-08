// 以史为鉴的每日自动回测快照：worker 每天收盘后按页面默认口径跑一次回测，把汇总写进 analogs_backtests；
// 读者「回测」页打开就直接读这里的最近结果与历史轨迹，不必自己触发那次全量计算。
// 口径与汇总分开存，换成别的参数时旧行仍自描述。纯价格统计，不涉及模型与资讯。
import { addDays, beijingDate } from "@aihot/contracts/time";
import { sql } from "@aihot/backend/db";
import { MIN_MATCHES } from "./analog.ts";

/** 一次回测的口径；与页面默认值一致。 */
export interface BacktestParams {
  window: number;
  horizon: number;
  /** 后市上涨比例阈值（百分数，0..100）。 */
  percent: number;
  /** 每日涨跌幅容差（百分点）。 */
  tolPercent: number;
}

/** 一次回测的汇总；字段与 /api/analogs/backtest 的汇总一致。 */
export interface BacktestSummary {
  /** 有足够历史、参与回测的标的数。 */
  instruments: number;
  /** 最早 / 最晚有信号的交易日；没有信号时是 null。 */
  start: string | null;
  end: string | null;
  /** 有入选标的的交易日数。 */
  days: number;
  picks: number;
  hits: number;
  rate: number;
  meanForward: number;
  /** 入选时所用历史相似区间的平均上涨比例（样本内，即筛选当时看到、通常接近阈值的比例）。 */
  matchedRate: number | null;
  /** 同期全历史无条件上涨比例，按入选次数加权（样本外对照：命中率是否明显偏离常态）。 */
  baseline: number | null;
}

/** 库里一行每日快照：运行日 + 口径 + 汇总（不含逐日明细）。 */
export interface BacktestRun extends BacktestSummary {
  /** 运行日（北京日期，YYYY-MM-DD）。 */
  date: string;
  window: number;
  horizon: number;
  percent: number;
  /** 每日涨跌幅容差（百分点）。 */
  tolerance: number;
  /** 该次回测要求的相似区间最少样本数。 */
  minMatches: number;
}

/** 最近 `days` 天的快照，按运行日倒序。 */
export async function recentBacktestRuns(days = 30): Promise<BacktestRun[]> {
  const span = Math.min(Math.max(1, Math.floor(days)), 90);
  const cutoff = addDays(beijingDate(new Date()), -(span - 1));
  return await sql<BacktestRun[]>`
    SELECT to_char(run_date, 'YYYY-MM-DD') AS date, "window", horizon, percent,
           tolerance::float8 AS tolerance, min_matches AS "minMatches", instruments,
           to_char(range_start, 'YYYY-MM-DD') AS start, to_char(range_end, 'YYYY-MM-DD') AS end,
           days, picks, hits, rate::float8 AS rate, mean_forward::float8 AS "meanForward",
           matched_rate::float8 AS "matchedRate", baseline_rate::float8 AS baseline
    FROM analogs_backtests WHERE run_date >= ${cutoff} ORDER BY run_date DESC`;
}

/** 写入或覆盖「今天」这一行快照（同一天重跑以最新一次为准）；返回实际落库的那一行。 */
export async function saveBacktestRun(params: BacktestParams, summary: BacktestSummary): Promise<BacktestRun> {
  const date = beijingDate(new Date());
  await sql`
    INSERT INTO analogs_backtests
      (run_date, "window", horizon, percent, tolerance, min_matches, instruments, range_start, range_end, days, picks, hits, rate, mean_forward, matched_rate, baseline_rate)
    VALUES
      (${date}, ${params.window}, ${params.horizon}, ${params.percent}, ${params.tolPercent}, ${MIN_MATCHES},
       ${summary.instruments}, ${summary.start}, ${summary.end}, ${summary.days}, ${summary.picks}, ${summary.hits}, ${summary.rate}, ${summary.meanForward},
       ${summary.matchedRate}, ${summary.baseline})
    ON CONFLICT (run_date) DO UPDATE SET
      "window" = EXCLUDED."window", horizon = EXCLUDED.horizon, percent = EXCLUDED.percent, tolerance = EXCLUDED.tolerance,
      min_matches = EXCLUDED.min_matches, instruments = EXCLUDED.instruments, range_start = EXCLUDED.range_start,
      range_end = EXCLUDED.range_end, days = EXCLUDED.days, picks = EXCLUDED.picks, hits = EXCLUDED.hits,
      rate = EXCLUDED.rate, mean_forward = EXCLUDED.mean_forward, matched_rate = EXCLUDED.matched_rate,
      baseline_rate = EXCLUDED.baseline_rate, created_at = now()`;
  return { date, window: params.window, horizon: params.horizon, percent: params.percent, tolerance: params.tolPercent, minMatches: MIN_MATCHES, ...summary };
}
