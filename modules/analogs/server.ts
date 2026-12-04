// 以史为鉴模块的后端插口。
// 1) 公开读取：GET /api/analogs 拿某标的最近 N 日走势在历史里找相似区间，给出后续 H 日上涨概率，
//    并附上每个区间的日线切片供页面画 K 线；GET /api/analogs/instruments 列出可分析的标的。
// 2) 后台：GET /api/admin/analogs 看自抓日线（美股个股与部分 A 股宽基）的覆盖；
//    POST /api/admin/analogs/refresh 手动刷新。
// 3) 排程：美股收盘后（北京时间次日清晨）抓一次自抓标的的日线（schedules）。
// 纯数学，不调用任何模型。
import type { FastifyInstance } from "fastify";
import { defineServerModule } from "@aihot/backend/modules";
import { adminHandler } from "@aihot/api/routes/admin-auth";
import { instruments, type Instrument } from "./universe.ts";
import { loadSeries } from "./backend/series.ts";
import { analyze, chartSegments } from "./backend/analog.ts";
import { coverage, refreshAll } from "./backend/quotes.ts";

/** 允许的模板窗口与观察天数；与页面的选择一致。 */
const WINDOWS = [3, 5, 7] as const;
const HORIZONS = [1, 3] as const;
const DEFAULT_TOP = 20;
const MAX_TOP = 100;
/** 画 K 线时在区间前后各留多少个交易日当上下文。 */
const CHART_CONTEXT = 40;

/** 对外的标的信息（不含腾讯接口代码这类内部细节）。 */
function publicInstrument(item: Instrument) {
  return { code: item.code, name: item.name, market: item.market, kind: item.kind };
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
      const query = req.query as { code?: string; n?: string; h?: string; top?: string };
      const instrument = (await instruments()).find((item) => item.code === (query.code ?? ""));
      const window = Math.floor(Number(query.n));
      const horizon = Math.floor(Number(query.h));
      const top = Math.floor(Number(query.top ?? DEFAULT_TOP));
      if (!instrument) return reply.code(400).send({ error: "Unknown instrument" });
      if (!(WINDOWS as readonly number[]).includes(window)) return reply.code(400).send({ error: "Unsupported window" });
      if (!(HORIZONS as readonly number[]).includes(horizon)) return reply.code(400).send({ error: "Unsupported horizon" });
      const topN = Number.isFinite(top) ? Math.min(Math.max(1, top), MAX_TOP) : DEFAULT_TOP;
      const bars = await loadSeries(instrument);
      const result = analyze(bars, window, horizon, topN);
      const chart = result ? chartSegments(bars, result, CHART_CONTEXT) : null;
      return reply.header("Cache-Control", "no-store").send({ instrument: publicInstrument(instrument), result, chart });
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
