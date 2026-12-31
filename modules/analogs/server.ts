// 以史为鉴模块的后端插口。
// 1) 公开读取：GET /api/analogs 拿某标的最近 N 日走势在历史里找相似区间（逐日方向一致、涨跌幅在容差 t 内），
//    给出后续 H 日上涨概率，并附上每个区间的日线切片供页面画 K 线；GET /api/analogs/instruments 列出可分析的标的。
//    GET /api/analogs/screen 用同一套口径筛出全部合格标的；GET /api/analogs/backtest 逐日滚动回测筛选参数的历史准确率；
//    GET /api/analogs/backtests 读每日自动回测留下的快照（见第 3 条）。
// 2) 固定规则口径：GET /api/analogs/rules 用一套固定规则（连续 N 日同向、累计幅度可限定）筛出全部标的、
//    按「符合后上涨概率 − 无条件基准」的超额从高到低排序（可用 p 只保留上涨比例达阈值的标的），
//    并附 reference 给出这条规则下胜率的大致水平（样本达标标的的中位数）；GET /api/analogs/rule 看单只标的的符合区间与 K 线切片。
// 3) 后台：GET /api/admin/analogs 看自抓日线（美股个股与部分 A 股宽基）的覆盖；
//    POST /api/admin/analogs/refresh 手动刷新。
// 4) 排程：美股收盘后（北京时间次日清晨）抓一次自抓标的的日线；日线刷新后再按页面默认口径自动回测一次，
//    把汇总写进 analogs_backtests，读者打开回测页直接看到最近结果与历史轨迹。
// 纯数学，不调用任何模型。
import type { FastifyInstance } from "fastify";
import { defineServerModule } from "@aihot/backend/modules";
import { adminHandler } from "@aihot/api/routes/admin-auth";
import { instruments, type Instrument } from "./universe.ts";
import { loadSeries, loadCloses, type Bar } from "./backend/series.ts";
import { analyze, backtest, baselineUpRate, chartSegments, ruleApproach, ruleChartSegments, ruleReference, ruleResult, ruleScreen, screen, MIN_MATCHES, type RuleApproach, type RuleScreen, type Screen, type StreakRule } from "./backend/analog.ts";
import { recentBacktestRuns, saveBacktestRun, type BacktestSummary } from "./backend/backtests.ts";
import { coverage, refreshAll } from "./backend/quotes.ts";

/** 允许的模板窗口与观察天数；与页面的选择一致。 */
const WINDOWS = [3, 5, 7] as const;
const HORIZONS = [1, 3] as const;
const DEFAULT_TOP = 20;
const MAX_TOP = 100;
/** 每日涨跌幅容差（绝对值，百分点）：两段走势的每一天允许差这么多，最多不超过 20 个百分点。默认 1。 */
const DEFAULT_TOLERANCE = 1;
const MAX_TOLERANCE = 20;
/** 固定规则的累计幅度（百分点）：目标幅度上限，以及幅度容差的默认值与上限。 */
const MAX_MOVE = 50;
const DEFAULT_MOVE_TOLERANCE = 1;
const MAX_MOVE_TOLERANCE = 20;
/** 画 K 线时在区间前后各留多少个交易日当上下文。 */
const CHART_CONTEXT = 40;
/** 每日自动回测的口径：页面默认值（观察 3 日、往后看 1 日、上涨比例 ≥ 80%、涨跌幅容差 ±1 点）。 */
const DAILY_BACKTEST: Params = { window: 3, horizon: 1, threshold: 0.8, percent: 80, tolerance: 0.01, tolPercent: 1 };
/** GET /api/analogs/backtests 默认回看多少天的快照（与 recentBacktestRuns 的上限一致）。 */
const DEFAULT_RUN_DAYS = 30;
/** 日线一天只在收盘后刷新一次，这些纯价格计算的结果让浏览器短期复用，避免每次点击都重算全量。 */
const CACHE_CONTROL = "public, max-age=300, s-maxage=300, must-revalidate";

/** 窗口 / 观察天数 / 上涨比例（百分数）/ 涨跌幅容差（百分点）四个筛选参数。 */
interface Params {
  window: number;
  horizon: number;
  /** 阈值的小数形式（0..1），算法用。 */
  threshold: number;
  /** 阈值的百分数形式（0..100），展示与落库用。 */
  percent: number;
  /** 容差的小数形式，算法用。 */
  tolerance: number;
  /** 容差的百分点形式，展示与落库用。 */
  tolPercent: number;
}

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
function readQuery(query: { n?: string; h?: string; p?: string; t?: string }): Params | null {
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

/** 固定规则的参数：连续天数 / 方向 / 目标幅度（可空）/ 幅度容差 / 往后看天数 / 上涨比例阈值；不合法时返回 null。 */
interface RuleParams extends StreakRule {
  horizon: number;
  /** 上涨比例阈值的小数形式（0..1），算法用；缺省 0 表示不筛。 */
  threshold: number;
  /** 阈值的百分数形式（0..100），展示用。 */
  percent: number;
}

/**
 * 读固定规则的查询参数：n 连续天数、h 往后看天数、dir 方向（down 连跌 / up 连涨，缺省连跌）、
 * m 目标累计幅度（百分点，缺省或不填表示不限）、mt 幅度容差（百分点，缺省 1）、
 * p 上涨比例阈值（百分数，缺省 0 表示不筛）。窗口与观察天数沿用模板口径的可选值；任一项不合法回 null。
 */
function readRuleQuery(query: { n?: string; h?: string; dir?: string; m?: string; mt?: string; p?: string }): RuleParams | null {
  const streak = Math.floor(Number(query.n));
  const horizon = Math.floor(Number(query.h));
  if (!(WINDOWS as readonly number[]).includes(streak)) return null;
  if (!(HORIZONS as readonly number[]).includes(horizon)) return null;
  const direction = query.dir ?? "down";
  if (direction !== "down" && direction !== "up") return null;
  let move: number | null = null;
  if (query.m !== undefined && query.m !== "") {
    const parsed = Number(query.m);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > MAX_MOVE) return null;
    move = parsed;
  }
  const moveTolerance = query.mt === undefined || query.mt === "" ? DEFAULT_MOVE_TOLERANCE : Number(query.mt);
  if (!Number.isFinite(moveTolerance) || moveTolerance < 0 || moveTolerance > MAX_MOVE_TOLERANCE) return null;
  const percent = query.p === undefined || query.p === "" ? 0 : Number(query.p);
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) return null;
  return { streak, direction, move, moveTolerance, horizon, threshold: percent / 100, percent };
}

/** 回测结果：有信号标的的逐日明细 + 汇总；汇总字段与 /api/analogs/backtest 的响应一致。 */
interface BacktestResult extends BacktestSummary {
  /** 有入选标的的每一天：入选数、上涨数、当日准确率与平均后续涨跌。 */
  daily: Array<{ date: string; picks: number; hits: number; rate: number; meanForward: number }>;
}

/** 对全部标的按给定口径逐日回测再按日汇总；路由与每日排程共用。 */
async function runBacktest(params: Params): Promise<BacktestResult> {
  const list = await instruments();
  const map = await allCloses();
  const daily = new Map<string, { picks: number; hits: number; sumForward: number }>();
  let covered = 0;
  // 样本内对照：入选时用到的历史比例之和；样本外基准：入选标的同期全历史无条件上涨比例之和。两者都按入选次数取平均。
  let sumMatchedRate = 0;
  let sumBaseline = 0;
  for (const item of list) {
    const bars = map.get(item.code);
    if (!bars || bars.length < 2 * params.window + params.horizon + 2) continue;
    covered += 1;
    const base = baselineUpRate(bars, params.window, params.horizon);
    for (const point of backtest(bars, params.window, params.horizon, params.threshold, params.tolerance)) {
      const acc = daily.get(point.date) ?? { picks: 0, hits: 0, sumForward: 0 };
      acc.picks += point.picks;
      acc.hits += point.hits;
      acc.sumForward += point.sumForward;
      daily.set(point.date, acc);
      sumMatchedRate += point.matchedRate;
      sumBaseline += base ?? 0;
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
  return {
    instruments: covered,
    start: rows[0]?.date ?? null,
    end: rows.at(-1)?.date ?? null,
    days: rows.length,
    picks,
    hits,
    rate: picks ? hits / picks : 0,
    meanForward: picks ? sumForward / picks : 0,
    matchedRate: picks ? sumMatchedRate / picks : 0,
    baseline: picks ? sumBaseline / picks : 0,
    daily: rows,
  };
}

export default defineServerModule({
  name: "analogs",
  http(app: FastifyInstance) {
    // 可分析的标的清单：A 股宽基与个股、美股宽基与个股。
    app.get("/api/analogs/instruments", async (_req, reply) => {
      return reply.header("Cache-Control", CACHE_CONTROL).send({ instruments: (await instruments()).map(publicInstrument) });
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
      return reply.header("Cache-Control", CACHE_CONTROL).send({ instrument: publicInstrument(instrument), tolerance: tolPercent, result, chart });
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
      return reply.header("Cache-Control", CACHE_CONTROL).send({ window: params.window, horizon: params.horizon, percent: params.percent, tolerance: params.tolPercent, minMatches: MIN_MATCHES, count: results.length, results });
    });
    // 固定规则筛选：把「连续 N 日同向（累计幅度可限定）」套进全部标的历史，列出符合区间样本足够、且上涨比例达阈值的标的，
    // 按「符合后上涨概率 − 无条件基准」的超额从高到低（再比概率、样本数）；另附 reference 说明这条规则下胜率的大致水平。
    app.get("/api/analogs/rules", async (req, reply) => {
      const params = readRuleQuery(req.query as { n?: string; h?: string; dir?: string; m?: string; mt?: string; p?: string });
      if (!params) return reply.code(400).send({ error: "Unsupported parameters" });
      const list = await instruments();
      const map = await allCloses();
      const rule: StreakRule = { streak: params.streak, direction: params.direction, move: params.move, moveTolerance: params.moveTolerance };
      // 先不按阈值筛，收下所有样本下限达标的标的：既用来算参照（这条规则下胜率大致多少），也在内存里按阈值筛。
      // 每只再带上「当下匹配程度」（最近 streak 日的方向与还差几日），供页面观察现状。
      const qualified: Array<ReturnType<typeof publicInstrument> & RuleScreen & { approach: RuleApproach | null }> = [];
      for (const item of list) {
        const bars = map.get(item.code);
        if (!bars || bars.length === 0) continue;
        const hit = ruleScreen(bars, rule, params.horizon, MIN_MATCHES);
        if (hit) qualified.push({ ...publicInstrument(item), ...hit, approach: ruleApproach(bars, rule) });
      }
      const excess = (hit: RuleScreen) => hit.matched.upProbability - hit.baseline.upProbability;
      const results = qualified.filter((hit) => hit.matched.upProbability >= params.threshold);
      results.sort((a, b) => excess(b) - excess(a) || b.matched.upProbability - a.matched.upProbability || b.matchedCount - a.matchedCount);
      return reply.header("Cache-Control", CACHE_CONTROL).send({
        streak: params.streak, direction: params.direction, move: params.move, moveTolerance: params.moveTolerance,
        horizon: params.horizon, percent: params.percent, minMatches: MIN_MATCHES, reference: ruleReference(qualified),
        count: results.length, results,
      });
    });
    // 固定规则单只标的：列出全部符合区间与其后 H 日表现，并附各区间日线切片供页面画 K 线。
    app.get("/api/analogs/rule", async (req, reply) => {
      const query = req.query as { code?: string; n?: string; h?: string; dir?: string; m?: string; mt?: string; p?: string; top?: string };
      const instrument = (await instruments()).find((item) => item.code === (query.code ?? ""));
      if (!instrument) return reply.code(400).send({ error: "Unknown instrument" });
      const params = readRuleQuery(query);
      if (!params) return reply.code(400).send({ error: "Unsupported parameters" });
      const top = Math.floor(Number(query.top ?? DEFAULT_TOP));
      const topN = Number.isFinite(top) ? Math.min(Math.max(1, top), MAX_TOP) : DEFAULT_TOP;
      const rule: StreakRule = { streak: params.streak, direction: params.direction, move: params.move, moveTolerance: params.moveTolerance };
      const bars = await loadSeries(instrument);
      const result = ruleResult(bars, rule, params.horizon, topN);
      const chart = result ? ruleChartSegments(bars, result, CHART_CONTEXT) : null;
      return reply.header("Cache-Control", CACHE_CONTROL).send({
        instrument: publicInstrument(instrument), moveTolerance: params.moveTolerance, result, chart,
      });
    });
    // 回测：对历史上每个交易日，用当天的历史筛出合格标的，再看它们之后 H 日是否收涨；按日汇总准确率。
    app.get("/api/analogs/backtest", async (req, reply) => {
      const params = readQuery(req.query as { n?: string; h?: string; p?: string; t?: string });
      if (!params) return reply.code(400).send({ error: "Unsupported parameters" });
      const result = await runBacktest(params);
      return reply.header("Cache-Control", CACHE_CONTROL).send({
        window: params.window, horizon: params.horizon, percent: params.percent, tolerance: params.tolPercent, minMatches: MIN_MATCHES, ...result,
      });
    });
    // 每日自动回测：worker 按页面默认口径每天落一行快照，这里读最近若干天的轨迹给回测页直接展示，不必手动触发。
    app.get("/api/analogs/backtests", async (req, reply) => {
      const query = req.query as { days?: string };
      const days = Math.floor(Number(query.days ?? DEFAULT_RUN_DAYS));
      const runs = await recentBacktestRuns(Number.isFinite(days) ? days : DEFAULT_RUN_DAYS);
      return reply.header("Cache-Control", CACHE_CONTROL).send({ runs });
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
    {
      name: "analogs.backtest",
      // 日线刷新之后（北京时间次日清晨 06:40）按页面默认口径回测一次，把当天汇总落进快照表。
      // 纯本地价格统计，不访问外部服务、不调用模型，所以不设安全阀。
      cron: "40 6 * * 2-6",
      missed: "once",
      run: async () => {
        const summary = await runBacktest(DAILY_BACKTEST);
        await saveBacktestRun(
          { window: DAILY_BACKTEST.window, horizon: DAILY_BACKTEST.horizon, percent: DAILY_BACKTEST.percent, tolPercent: DAILY_BACKTEST.tolPercent },
          summary,
        );
        return { instruments: summary.instruments, picks: summary.picks, hits: summary.hits, days: summary.days };
      },
    },
  ],
});
