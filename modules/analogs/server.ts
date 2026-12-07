// 以史为鉴模块的后端插口。
// 1) 公开读取：GET /api/analogs 拿某标的最近 N 日走势在历史里找相似区间（逐日方向一致、涨跌幅在容差 t 内），
//    给出后续 H 日上涨概率，并附上每个区间的日线切片供页面画 K 线；GET /api/analogs/instruments 列出可分析的标的。
//    GET /api/analogs/screen 用同一套口径筛出全部合格标的；GET /api/analogs/backtest 逐日滚动回测筛选参数的历史准确率。
// 2) 后台：GET /api/admin/analogs 看自抓日线（美股个股与部分 A 股宽基）的覆盖；
//    POST /api/admin/analogs/refresh 手动刷新。
// 3) 排程：美股收盘后（北京时间次日清晨）抓一次自抓标的的日线（schedules）。
// 纯数学，不调用任何模型。
import type { FastifyInstance } from "fastify";
import { defineServerModule } from "@aihot/backend/modules";
import { adminHandler } from "@aihot/api/routes/admin-auth";
import { instruments, type Instrument } from "./universe.ts";
import { loadSeries, loadCloses, type Bar } from "./backend/series.ts";
import { analyze, backtest, chartSegments, screen, type Screen } from "./backend/analog.ts";
import { coverage, refreshAll } from "./backend/quotes.ts";

/** 允许的模板窗口与观察天数；与页面的选择一致。 */
const WINDOWS = [3, 5, 7] as const;
const HORIZONS = [1, 3] as const;
const DEFAULT_TOP = 20;
const MAX_TOP = 100;
/** 每日涨跌幅容差（绝对值，百分点）：两段走势的每一天允许差这么多，最多不超过 20 个百分点。默认 1。 */
const DEFAULT_TOLERANCE = 1;
const MAX_TOLERANCE = 20;
/** 画 K 线时在区间前后各留多少个交易日当上下文。 */
const CHART_CONTEXT = 40;

/** 对外的标的信息（不含腾讯接口代码这类内部细节）。 */
function publicInstrument(item: Instrument) {
  return { code: item.code, name: item.name, market: item.market, kind: item.kind };
}

/** 读每日涨跌幅容差（百分点）：缺省用默认值，非数字或越界回 null。 */
function readTolerance(raw: string | undefined): number | null {
  const percent = raw === undefined ? DEFAULT_TOLERANCE : Number(raw);
  if (!Number.isFinite(percent) || percent < 0 || percent > MAX_TOLERANCE) return null;
  return percent;
}

/**
 * 筛选与回测要一次算完整个清单，收盘序列跟着标的清单一起缓存：
 * instruments() 每十分钟换一份新数组，这里用数组引用判断是否要重取，不必自己计时。
 */
let closesCache: { list: readonly Instrument[]; map: Map<string, Bar[]> } | null = null;
async function allCloses(): Promise<Map<string, Bar[]>> {
  const list = await instruments();
  if (closesCache && closesCache.list === list) return closesCache.map;
  const map = await loadCloses(list);
  closesCache = { list, map };
  return map;
}

/** 窗口 / 观察天数 / 上涨比例（百分数）/ 涨跌幅容差（百分点）四个筛选参数；不合法时返回 null。 */
function readQuery(query: { n?: string; h?: string; p?: string; t?: string }): { window: number; horizon: number; threshold: number; percent: number; tolerance: number; tolPercent: number } | null {
  const window = Math.floor(Number(query.n));
  const horizon = Math.floor(Number(query.h));
  const percent = Number(query.p);
  const tolPercent = readTolerance(query.t);
  if (!(WINDOWS as readonly number[]).includes(window)) return null;
  if (!(HORIZONS as readonly number[]).includes(horizon)) return null;
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) return null;
  if (tolPercent === null) return null;
  return { window, horizon, threshold: percent / 100, percent, tolerance: tolPercent / 100, tolPercent };
}

export default defineServerModule({
  name: "analogs",
  http(app: FastifyInstance) {
    // 可分析的标的清单：A 股宽基与个股、美股宽基与个股。
    app.get("/api/analogs/instruments", async (_req, reply) => {
      return reply.header("Cache-Control", "no-store").send({ instruments: (await instruments()).map(publicInstrument) });
    });
    // 以史为鉴：把最近 N 日走势在历史里比对，返回后续 H 日的上涨概率、全历史基准，以及各区间的日线切片。
    app.get("/api/analogs", async (req, reply) => {
      const query = req.query as { code?: string; n?: string; h?: string; top?: string; t?: string };
      const instrument = (await instruments()).find((item) => item.code === (query.code ?? ""));
      const window = Math.floor(Number(query.n));
      const horizon = Math.floor(Number(query.h));
      const top = Math.floor(Number(query.top ?? DEFAULT_TOP));
      const tolPercent = readTolerance(query.t);
      if (!instrument) return reply.code(400).send({ error: "Unknown instrument" });
      if (!(WINDOWS as readonly number[]).includes(window)) return reply.code(400).send({ error: "Unsupported window" });
      if (!(HORIZONS as readonly number[]).includes(horizon)) return reply.code(400).send({ error: "Unsupported horizon" });
      if (tolPercent === null) return reply.code(400).send({ error: "Unsupported tolerance" });
      const topN = Number.isFinite(top) ? Math.min(Math.max(1, top), MAX_TOP) : DEFAULT_TOP;
      const bars = await loadSeries(instrument);
      const result = analyze(bars, window, horizon, topN, tolPercent / 100);
      const chart = result ? chartSegments(bars, result, CHART_CONTEXT) : null;
      return reply.header("Cache-Control", "no-store").send({ instrument: publicInstrument(instrument), tolerance: tolPercent, result, chart });
    });
    // 筛选：按当前窗口口径算相似区间后市上涨比例，列出全部 ≥ 阈值的标的，按比例从高到低。
    app.get("/api/analogs/screen", async (req, reply) => {
      const params = readQuery(req.query as { n?: string; h?: string; p?: string; t?: string });
      if (!params) return reply.code(400).send({ error: "Unsupported parameters" });
      const list = await instruments();
      const map = await allCloses();
      const results: Array<ReturnType<typeof publicInstrument> & Screen> = [];
      for (const item of list) {
        const bars = map.get(item.code);
        if (!bars || bars.length === 0) continue;
        const hit = screen(bars, params.window, params.horizon, params.threshold, params.tolerance);
        if (hit) results.push({ ...publicInstrument(item), ...hit });
      }
      results.sort((a, b) => b.matched.upProbability - a.matched.upProbability || b.matchedCount - a.matchedCount);
      return reply.header("Cache-Control", "no-store").send({ window: params.window, horizon: params.horizon, percent: params.percent, tolerance: params.tolPercent, count: results.length, results });
    });
    // 回测：对历史上每个交易日，用当天的历史筛出合格标的，再看它们之后 H 日是否收涨；按日汇总准确率。
    app.get("/api/analogs/backtest", async (req, reply) => {
      const params = readQuery(req.query as { n?: string; h?: string; p?: string; t?: string });
      if (!params) return reply.code(400).send({ error: "Unsupported parameters" });
      const list = await instruments();
      const map = await allCloses();
      const daily = new Map<string, { picks: number; hits: number; sumForward: number }>();
      let covered = 0;
      for (const item of list) {
        const bars = map.get(item.code);
        if (!bars || bars.length < 2 * params.window + params.horizon + 2) continue;
        covered += 1;
        for (const point of backtest(bars, params.window, params.horizon, params.threshold, params.tolerance)) {
          const acc = daily.get(point.date) ?? { picks: 0, hits: 0, sumForward: 0 };
          acc.picks += point.picks;
          acc.hits += point.hits;
          acc.sumForward += point.sumForward;
          daily.set(point.date, acc);
        }
      }
      let picks = 0;
      let hits = 0;
      let sumForward = 0;
      const rows = [...daily.entries()]
        .map(([date, acc]) => ({ date, picks: acc.picks, hits: acc.hits, rate: acc.picks ? acc.hits / acc.picks : 0, meanForward: acc.picks ? acc.sumForward / acc.picks : 0 }))
        .sort((a, b) => a.date.localeCompare(b.date));
      for (const row of rows) {
        picks += row.picks;
        hits += row.hits;
        sumForward += row.meanForward * row.picks;
      }
      return reply.header("Cache-Control", "no-store").send({
        window: params.window, horizon: params.horizon, percent: params.percent, tolerance: params.tolPercent, instruments: covered,
        start: rows[0]?.date ?? null, end: rows.at(-1)?.date ?? null,
        days: rows.length, picks, hits, rate: picks ? hits / picks : 0, meanForward: picks ? sumForward / picks : 0,
        daily: rows,
      });
    });
    app.get("/api/admin/analogs", adminHandler(async (_req, reply) => {
      return reply.send(await coverage());
    }));
    app.post("/api/admin/analogs/refresh", adminHandler(async (_req, reply) => {
      const out = await refreshAll();
      return reply.send({ stocks: out.length, bars: out.reduce((sum, row) => sum + row.bars, 0) });
    }));
  },
  schedules: [
    {
      name: "analogs.quotes",
      // 美股当日收盘后（北京时间次日清晨 06:10）抓一次，覆盖美股周一到周五的交易日。
      cron: "10 6 * * 2-6",
      missed: "once",
      when: () => process.env.COLLECT_ENABLED === "true",
      run: async () => {
        const out = await refreshAll();
        return { stocks: out.length, bars: out.reduce((sum, row) => sum + row.bars, 0) };
      },
    },
  ],
});
