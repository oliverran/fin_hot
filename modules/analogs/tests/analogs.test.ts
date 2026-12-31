// 以史为鉴模块的算法、取数与对外接口。
// 算法只用收盘价：相似区间要求逐日涨跌方向都与当前窗口一致、且每日涨跌幅之差不超过容差，再用每日涨跌幅的
// 皮尔逊相关排序挑展示段，统计其后 H 日收涨的比例，并与全历史基准并列；筛选与回测复用同一套口径，
// 且都要求相似区间样本不少于 MIN_MATCHES（否则比例不可外推）。
// 取数覆盖腾讯日线响应解析（开高低收）与首次补齐的翻页；每日自动回测的汇总写入 analogs_backtests 后能按运行日读回。
// 接口验证公开读得到、参数不合法回 400、后台未登录回 401。
// 全程不访问任何外部服务：腾讯响应与翻页都用本地假数据，库只用本模块自己的 analogs_quotes 与 analogs_backtests。
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { buildApp } from "../../../apps/api/src/app.ts";
import { closeDb, sql } from "@aihot/backend/db";
import { installModules } from "@aihot/backend/modules";
import { beijingDate } from "@aihot/contracts/time";
import { analyze, backtest, MIN_MATCHES, pearson, ruleApproach, ruleReference, ruleResult, ruleScreen, screen, type Bar, type StreakRule } from "../backend/analog.ts";
import { recentBacktestRuns, saveBacktestRun } from "../backend/backtests.ts";
import { backfillQuoteBars, coverage, parseQuoteBars, type QuoteBar } from "../backend/quotes.ts";
import { SELF_FETCHED, type Instrument } from "../universe.ts";
import analogs from "../server.ts";

installModules([analogs]);
const app = await buildApp();

/** 默认每日涨跌幅容差：1 个百分点。 */
const TOL = 0.01;

/** 第 index 天（自 2020-01-01 起），只用来当日期标签。 */
function isoDay(index: number): string {
  return new Date(Date.UTC(2020, 0, 1) + index * 86_400_000).toISOString().slice(0, 10);
}

/** 周期为 6 的涨跌节奏反复叠乘：相隔 6 天的窗口形状完全一致，用来验证「找得到相似区间」。 */
const RATES = [1.02, 1.01, 0.99, 1.0, 1.03, 0.98];
function periodic(n: number): Bar[] {
  const bars: Bar[] = [];
  let close = 100;
  for (let i = 0; i < n; i++) {
    close *= RATES[i % RATES.length]!;
    bars.push({ date: isoDay(i), close });
  }
  return bars;
}

/** 固定种子的伪随机序列：相关系数各不一般，方便验证「照抄进来的窗口排第一」。 */
function seeded(seed: number, n: number): Bar[] {
  let state = seed;
  const next = () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648;
  return Array.from({ length: n }, (_, i) => ({ date: isoDay(i), close: 50 + next() * 50 }));
}

/** 一批收盘价对应的测试日线行。 */
function quoteRows(code: string, closes: readonly number[]) {
  return closes.map((close, i) => ({ code, trade_date: isoDay(i), open: close, high: close, low: close, close, source: "test" }));
}

before(async () => {
  await sql`DELETE FROM analogs_quotes WHERE code IN ('AAPL', 'MSFT', 'GOOGL')`;
  // 微软：每 4 个交易日里连跌 3 天、第 4 天反弹，3 连跌的区间之后几乎必涨；
  // 谷歌：一路阴跌，3 连跌之后依然下跌。两只用来对照「相对基准」的排序与参照口径。
  const msft: number[] = [];
  let price = 200;
  for (let i = 0; i < 40; i++) msft.push((price += i % 4 === 3 ? 5 : -1));
  const googl = Array.from({ length: 40 }, (_, i) => 300 - i * 0.5);
  await sql`INSERT INTO analogs_quotes ${sql([
    ...quoteRows("AAPL", periodic(40).map((bar) => bar.close)),
    ...quoteRows("MSFT", msft),
    ...quoteRows("GOOGL", googl),
  ])}`;
});

after(async () => {
  await sql`DELETE FROM analogs_quotes WHERE code IN ('AAPL', 'MSFT', 'GOOGL')`;
  await sql`DELETE FROM analogs_backtests`;
  await app.close();
  installModules([]);
  await closeDb();
});

test("皮尔逊相关系数：同步为 1、反向为 -1、无波动为 null", () => {
  assert.equal(pearson([1, 2, 3], [2, 4, 6]), 1);
  assert.equal(pearson([1, 2, 3], [3, 2, 1]), -1);
  assert.equal(pearson([1, 1, 1], [1, 2, 3]), null);
});

test("历史太短或毫无波动时不给结论", () => {
  assert.equal(analyze(periodic(5), 3, 1, 5, TOL), null);
  assert.equal(analyze(periodic(30).map((bar) => ({ ...bar, close: 100 })), 3, 1, 5, TOL), null);
});

test("找得到照抄进来的那段历史：相关系数为 1，排在最前", () => {
  const bars = seeded(7, 60);
  // 把当前窗口的收盘形状原样抄到更早的一段上。
  const template = bars.slice(56, 60).map((bar) => bar.close);
  template.forEach((close, k) => { bars[10 + k] = { ...bars[10 + k]!, close }; });

  const result = analyze(bars, 3, 1, 5, TOL);
  assert.ok(result);
  assert.equal(result.matches[0]!.start, bars[10]!.date);
  assert.equal(result.matches[0]!.date, bars[13]!.date);
  assert.ok(result.matches[0]!.correlation > 0.999999);
});

test("相似区间互不重叠；匹配样本统计全部方向一致的窗口、展示段只取前若干", () => {
  const bars = periodic(30);
  const result = analyze(bars, 3, 1, 5, TOL);
  assert.ok(result);
  assert.ok(result.matches.length > 0 && result.matches.length <= 5);
  assert.equal(result.asOf, bars.at(-1)!.date);
  assert.equal(result.windowStart, bars[bars.length - 4]!.date);

  // 挑出的展示段两两至少隔开 window + horizon 个交易日。
  const at = new Map(bars.map((bar, i) => [bar.date, i]));
  const picks = result.matches.map((match) => at.get(match.date)!);
  for (let i = 0; i < picks.length; i++) {
    for (let j = i + 1; j < picks.length; j++) {
      assert.ok(Math.abs(picks[i]! - picks[j]!) >= result.window + result.horizon);
    }
  }

  // matched 统计全部方向一致的窗口，样本量不少于展示段；基准：每个能看满 H 日的交易日都算一个。
  assert.equal(result.matched.count, result.matchedCount);
  assert.ok(result.matchedCount >= result.matches.length);
  assert.equal(result.baseline.count, bars.length - result.window - result.horizon);
});

test("涨跌幅容差：方向一致但幅度差超过容差的不算相似，放宽后才纳入", () => {
  // 逐日收益率：历史窗口与模板方向相同，但第一天差了 2 个百分点。
  const rates = [0.03, 0.02, -0.01, 0, 0.01, 0.01, 0.02, -0.01];
  const bars: Bar[] = [{ date: isoDay(0), close: 100 }];
  let close = 100;
  rates.forEach((rate, i) => {
    close *= 1 + rate;
    bars.push({ date: isoDay(i + 1), close });
  });
  // 容差 1 个百分点：唯一同方向的窗口差了 2 个百分点，被排除，没有结论。
  assert.equal(analyze(bars, 3, 1, 5, 0.01), null);
  // 放宽到 3 个百分点（盖过那 2 个百分点的差）：该窗口纳入，样本量为 1。
  const loose = analyze(bars, 3, 1, 5, 0.03);
  assert.ok(loose);
  assert.equal(loose.matchedCount, 1);
});

test("筛选：达到阈值才命中，正好等于阈值也算命中", () => {
  const bars = periodic(30);
  const stats = analyze(bars, 3, 1, 5, TOL);
  assert.ok(stats);
  const hit = screen(bars, 3, 1, stats.matched.upProbability, TOL);
  assert.ok(hit);
  assert.equal(hit.matched.upProbability, stats.matched.upProbability);
  assert.equal(screen(bars, 3, 1, stats.matched.upProbability + 0.01, TOL), null);
  // 相似区间样本少于 3 段时不算有效标的，即使上涨比例达标。
  assert.ok(analyze(periodic(14), 3, 1, 5, TOL));
  assert.equal(screen(periodic(14), 3, 1, 0, TOL), null);
  // 历史不足的序列不参与筛选。
  assert.equal(screen(periodic(5), 3, 1, 0, TOL), null);
});

test("回测：单边上涨的序列里每天入选且全部命中；阈值过高则没有信号", () => {
  const bars = Array.from({ length: 30 }, (_, i) => ({ date: isoDay(i), close: 100 + i }));
  const points = backtest(bars, 3, 1, 0.8, TOL);
  // 起步隔出 2*3+1+1=8 天的历史，再等桶内已实现样本凑够 MIN_MATCHES=3 后（第 10 天）开始入选，到还看得满 H 日的那天（第 28 天）为止。
  assert.equal(points.length, 19);
  assert.ok(points.every((point) => point.picks === 1 && point.hits === 1));
  // 样本内比例：单边上涨里历史相似区间全部收涨，即筛选时看到的就是 100%。
  assert.ok(points.every((point) => point.matchedRate === 1));
  assert.equal(points[0]!.date, isoDay(10));
  // 比例要求 100% 以上时没有任何一天达标。
  assert.equal(backtest(bars, 3, 1, 1.01, TOL).length, 0);
});

/** 规则：连续 streak 日某方向、可选限定整段累计幅度。幅度容差默认 1 个百分点。 */
function rule(streak: number, direction: "down" | "up", move: number | null = null, moveTolerance = 1): StreakRule {
  return { streak, direction, move, moveTolerance };
}

test("固定规则：统计连续下跌的区间与后市上涨比例，全历史基准按同口径", () => {
  // 两段温和的 3 连跌（各 1 段窗口）+ 一段陡峭的 4 连跌（跨 2 段窗口）。
  const closes = [100, 101, 102, 101, 100, 99, 101, 102, 101, 100, 99, 100, 101, 90, 80, 70, 60, 65, 70];
  const bars: Bar[] = closes.map((close, i) => ({ date: isoDay(i), close }));

  const all = ruleResult(bars, rule(3, "down"), 1, 20);
  assert.ok(all);
  // 3 连跌的窗口共 4 段；其中 3 段之后收涨。
  assert.equal(all.matchedCount, 4);
  assert.equal(all.matched.up, 3);
  assert.equal(all.matched.upProbability, 0.75);
  // 展示段每段都是 3 个交易日，且互不重叠。
  assert.ok(all.matches.length > 0);
  for (const match of all.matches) assert.equal(bars.findIndex((bar) => bar.date === match.date) - bars.findIndex((bar) => bar.date === match.start), 3);
  // 基准：每个能看满 H 日的交易日都算一个样本。
  assert.equal(all.baseline.count, bars.length - 1);
});

test("固定规则：限定累计幅度后只保留幅度接近的区间", () => {
  const closes = [100, 101, 102, 101, 100, 99, 101, 102, 101, 100, 99, 100, 101, 90, 80, 70, 60, 65, 70];
  const bars: Bar[] = closes.map((close, i) => ({ date: isoDay(i), close }));

  // 不限幅度：4 段全要。
  assert.equal(ruleResult(bars, rule(3, "down"), 1, 20)!.matchedCount, 4);
  // 累计跌幅接近 3%（±1 点）：只剩那两段温和的 3 连跌，陡峭的两段（约 -30%）被排除。
  const near = ruleResult(bars, rule(3, "down", 3, 1), 1, 20);
  assert.ok(near);
  assert.equal(near.matchedCount, 2);
  assert.equal(near.matched.upProbability, 1);
});

test("固定规则：连涨与连跌对称，单边上涨里连跌没有样本", () => {
  const bars: Bar[] = Array.from({ length: 12 }, (_, i) => ({ date: isoDay(i), close: 100 + i }));
  const up = ruleResult(bars, rule(3, "up"), 1, 20);
  assert.ok(up);
  // 第 3 个交易日（下标 3）到还看得满 H 日的那天（下标 10）都是 3 连涨的窗口。
  assert.equal(up.matchedCount, 8);
  assert.equal(up.matched.upProbability, 1);
  assert.equal(ruleResult(bars, rule(3, "down"), 1, 20), null);
});

test("规则筛选：符合区间样本少于 MIN_MATCHES 时不算有效标的", () => {
  const bars: Bar[] = Array.from({ length: 6 }, (_, i) => ({ date: isoDay(i), close: 100 + i }));
  // 只有 2 段 3 连涨窗口，达不到下限。
  assert.equal(ruleScreen(bars, rule(3, "up"), 1, MIN_MATCHES), null);
  assert.ok(ruleScreen(bars, rule(3, "up"), 1, 2));
  // 历史不足时不参与筛选。
  assert.equal(ruleScreen(bars.slice(0, 3), rule(3, "up"), 1, 1), null);
});

test("规则筛选：按上涨概率阈值只保留达标的标的", () => {
  // 3 连跌窗口共 4 段、其中 3 段之后收涨，历史上涨概率 0.75。
  const closes = [100, 101, 102, 101, 100, 99, 101, 102, 101, 100, 99, 100, 101, 90, 80, 70, 60, 65, 70];
  const bars: Bar[] = closes.map((close, i) => ({ date: isoDay(i), close }));

  // 不设阈值或正好等于概率：保留。
  assert.ok(ruleScreen(bars, rule(3, "down"), 1, MIN_MATCHES));
  assert.ok(ruleScreen(bars, rule(3, "down"), 1, MIN_MATCHES, 0.75));
  // 阈值高于该标的的历史概率：剔除。
  assert.equal(ruleScreen(bars, rule(3, "down"), 1, MIN_MATCHES, 0.8), null);
});

test("当下匹配程度：最近 N 日形态、末尾连续同向天数与是否已符合", () => {
  const bars = (closes: number[]): Bar[] => closes.map((close, i) => ({ date: isoDay(i), close }));

  // 最近三日的方向依次是 涨、跌、跌：末尾连跌 2 日，再跌一天就凑齐「连跌 3 日」。
  const near = ruleApproach(bars([10, 11, 10, 9]), rule(3, "down"));
  assert.ok(near);
  assert.deepEqual(near.recent, [1, -1, -1]);
  assert.equal(near.trailing, 2);
  assert.equal(near.matched, false);
  assert.ok(Math.abs(near.change + 0.1) < 1e-9);

  // 末尾 3 日全跌：方向凑齐，不限幅度时算已符合。
  assert.equal(ruleApproach(bars([10, 9, 8, 7]), rule(3, "down"))!.matched, true);
  // 同一段但要求累计跌幅 ≈ 3%（±1 点）：实际跌了 30%，方向对了幅度不对，不算符合。
  assert.equal(ruleApproach(bars([10, 9, 8, 7]), rule(3, "down", 3, 1))!.matched, false);
  // 最近一日反向：末尾连续同向归零，眼下还没开始走这条规则的形态。
  assert.equal(ruleApproach(bars([10, 9, 8, 9]), rule(3, "down"))!.trailing, 0);
  // 连涨口径对称。
  assert.deepEqual(ruleApproach(bars([10, 11, 12, 13]), rule(3, "up"))!.recent, [1, 1, 1]);
  // 日线不足 streak + 1 天时不给结论。
  assert.equal(ruleApproach(bars([10, 9, 8]), rule(3, "down")), null);
});

test("规则参照：取样本达标标的的中位数，一只都没有时为 null", () => {
  const outcome = (upProbability: number) => ({ count: 10, up: Math.round(upProbability * 10), upProbability, mean: 0, median: 0 });
  const hit = (upProbability: number, baseline: number) => ({ asOf: isoDay(0), matchedCount: 10, matched: outcome(upProbability), baseline: outcome(baseline) });

  assert.equal(ruleReference([]), null);
  assert.deepEqual(ruleReference([hit(0.4, 0.5), hit(0.6, 0.55), hit(0.9, 0.6)]), { count: 3, upProbability: 0.6, baseline: 0.55 });
  // 偶数个取中间两个的平均，避免个别极端标的把参照带偏。
  assert.equal(ruleReference([hit(0.1, 0.5), hit(0.9, 0.6)])!.upProbability, 0.5);
});

test("每日快照：写入后按运行日读回，同一天重跑只覆盖那一行", async () => {
  const params = { window: 3, horizon: 1, percent: 80, tolPercent: 1 };
  const summary = { instruments: 12, start: isoDay(0), end: isoDay(29), days: 10, picks: 30, hits: 24, rate: 0.8, meanForward: 0.01, matchedRate: 0.85, baseline: 0.52 };
  const saved = await saveBacktestRun(params, summary);
  assert.equal(saved.date, beijingDate(new Date()));
  assert.equal(saved.minMatches, MIN_MATCHES);

  // 同一天再跑一次：覆盖同一行，不新增。
  await saveBacktestRun(params, { ...summary, picks: 40, hits: 36, rate: 0.9, matchedRate: 0.82, baseline: 0.5 });
  const runs = await recentBacktestRuns(30);
  assert.equal(runs.length, 1);
  assert.equal(runs[0]!.date, beijingDate(new Date()));
  assert.equal(runs[0]!.window, 3);
  assert.equal(runs[0]!.horizon, 1);
  assert.equal(runs[0]!.percent, 80);
  assert.equal(runs[0]!.tolerance, 1);
  assert.equal(runs[0]!.minMatches, MIN_MATCHES);
  assert.equal(runs[0]!.picks, 40);
  assert.equal(runs[0]!.hits, 36);
  assert.equal(runs[0]!.rate, 0.9);
  assert.equal(runs[0]!.matchedRate, 0.82);
  assert.equal(runs[0]!.baseline, 0.5);
  assert.equal(runs[0]!.start, isoDay(0));
  assert.equal(runs[0]!.end, isoDay(29));
});

test("腾讯日线响应解析：取开高低收，坏行整页报错", () => {
  const ok = parseQuoteBars(
    { data: { "usAAPL.OQ": { qfqday: [["2024-01-02", "185", "185.5", "186", "184", "1000"]] } } },
    "usAAPL.OQ",
  );
  assert.deepEqual(ok, [{ date: "2024-01-02", open: 185, close: 185.5, high: 186, low: 184 }]);
  // 没有该代码的数据时当作空页，不是错误。
  assert.deepEqual(parseQuoteBars({ data: { "usAAPL.OQ": {} } }, "usAAPL.OQ"), []);
  // 坏行不能悄悄丢掉，否则会被误判成历史末页而停止翻页。
  assert.throws(() => parseQuoteBars({ data: { "usAAPL.OQ": { day: [["2024-13-99", "1", "1", "1", "1", "0"]] } } }, "usAAPL.OQ"));
  // 前复权价非正（送转/拆股后早期价格穿透到零或负）只跳过该行；高低越过开收时钳回开盘收盘之外。
  assert.deepEqual(
    parseQuoteBars(
      {
        data: {
          "usTSM.N": {
            qfqday: [
              ["2024-01-02", "1", "0", "1", "1", "0"],
              ["2024-01-03", "1", "-5", "1", "-5", "0"],
              ["2024-01-04", "99", "100", "101", "98", "0"],
              ["2024-01-05", "100", "100", "99", "101", "0"],
            ],
          },
        },
      },
      "usTSM.N",
    ),
    [
      { date: "2024-01-04", open: 99, close: 100, high: 101, low: 98 },
      { date: "2024-01-05", open: 100, close: 100, high: 100, low: 100 },
    ],
  );
});

test("首次补齐：先给起始取一页，再带结束日期逐页往回翻", async () => {
  const oldest = isoDay(361);
  const pages: QuoteBar[] = Array.from({ length: 640 }, (_, i) => ({ date: isoDay(1000 - i), open: 100 + i, close: 100 + i, high: 100 + i, low: 100 + i }));
  const older: QuoteBar[] = Array.from({ length: 10 }, (_, i) => ({ date: isoDay(360 - i), open: 50 + i, close: 50 + i, high: 50 + i, low: 50 + i }));
  const calls: Array<{ start?: string; end?: string; count: number }> = [];
  const fetchBars = async (_instrument: Instrument, opts: { start?: string; end?: string; count: number }) => {
    calls.push(opts);
    return calls.length === 1 ? pages : older;
  };
  const instrument: Instrument = { code: "usX", name: "X", market: "us", kind: "stock", tencent: "usX.OQ" };

  const bars = await backfillQuoteBars(instrument, fetchBars);
  assert.equal(calls.length, 2);
  assert.equal(calls[0]!.start, "2007-01-01");
  assert.ok(calls[0]!.end === undefined);
  // 往回翻页必须带上结束日期，且严格早于刚取到的最早那天。
  assert.ok(calls[1]!.end !== undefined && calls[1]!.end! < oldest);

  assert.equal(bars.length, 650);
  assert.deepEqual(bars, [...bars].sort((a, b) => a.date.localeCompare(b.date)));
  assert.equal(bars[0]!.date, isoDay(351));
  assert.equal(bars.at(-1)!.date, isoDay(1000));
});

test("后台覆盖情况：按清单列出每只自抓标的的日线", async () => {
  const out = await coverage();
  assert.equal(out.stocks.length, SELF_FETCHED.length);
  const apple = out.stocks.find((stock) => stock.code === "AAPL");
  assert.equal(apple?.days, 40);
  assert.equal(apple?.tencent, "usAAPL.OQ");
  assert.ok(out.updatedAt);
});

test("接口：公开读得到，参数不合法回 400，后台未登录回 401", async () => {
  const list = await app.inject({ method: "GET", url: "/api/analogs/instruments" });
  assert.equal(list.statusCode, 200);
  assert.ok((list.json() as { instruments: Array<{ code: string }> }).instruments.some((item) => item.code === "AAPL"));

  const open = await app.inject({ method: "GET", url: "/api/analogs?code=AAPL&n=3&h=1" });
  assert.equal(open.statusCode, 200);
  assert.equal(open.headers["cache-control"], "public, max-age=300, s-maxage=300, must-revalidate");
  const body = open.json() as {
    instrument: { code: string };
    result: { matches: unknown[]; matchedCount: number; matched: { count: number }; baseline: { count: number } } | null;
    chart: { current: { bars: unknown[] }; matches: unknown[] } | null;
  };
  assert.equal(body.instrument.code, "AAPL");
  assert.ok(body.result);
  assert.equal(body.result!.baseline.count, 40 - 3 - 1);
  // matched 统计全部方向一致的窗口，样本量不少于展示段。
  assert.equal(body.result!.matched.count, body.result!.matchedCount);
  assert.ok(body.result!.matches.length > 0);
  // 日线切片与相似区间一一对应，当前窗口也带足日线画蜡烛图。
  assert.ok(body.chart);
  assert.equal(body.chart!.matches.length, body.result!.matches.length);
  assert.ok(body.chart!.current.bars.length > 0);

  assert.equal((await app.inject({ method: "GET", url: "/api/analogs?code=ZZZZ&n=3&h=1" })).statusCode, 400);
  assert.equal((await app.inject({ method: "GET", url: "/api/analogs?code=AAPL&n=4&h=1" })).statusCode, 400);
  assert.equal((await app.inject({ method: "GET", url: "/api/analogs?code=AAPL&n=3&h=2" })).statusCode, 400);

  // 筛选与回测：参数不合法（比例越界、窗口不支持）回 400。
  assert.equal((await app.inject({ method: "GET", url: "/api/analogs/screen?n=3&h=1&p=120" })).statusCode, 400);
  assert.equal((await app.inject({ method: "GET", url: "/api/analogs/screen?n=4&h=1&p=80" })).statusCode, 400);
  assert.equal((await app.inject({ method: "GET", url: "/api/analogs/backtest?n=3&h=2&p=80" })).statusCode, 400);

  // 固定规则：列表公开读得到、带缓存头；单只标的的明细可读；参数不合法回 400。
  const rules = await app.inject({ method: "GET", url: "/api/analogs/rules?n=3&h=1&dir=down" });
  assert.equal(rules.statusCode, 200);
  assert.equal(rules.headers["cache-control"], "public, max-age=300, s-maxage=300, must-revalidate");
  const rulesBody = rules.json() as {
    streak: number;
    direction: string;
    horizon: number;
    percent: number;
    minMatches: number;
    reference: { count: number; upProbability: number; baseline: number } | null;
    results: Array<{
      code: string;
      matched: { upProbability: number };
      baseline: { upProbability: number };
      approach: { recent: number[]; trailing: number; change: number; matched: boolean } | null;
    }>;
  };
  assert.equal(rulesBody.streak, 3);
  assert.equal(rulesBody.direction, "down");
  assert.equal(rulesBody.percent, 0);
  assert.equal(rulesBody.minMatches, MIN_MATCHES);
  // 参照按「样本达标、尚未按阈值筛过」的标的算；阈值 0 时全都在结果里。
  assert.ok(rulesBody.reference);
  assert.equal(rulesBody.reference!.count, rulesBody.results.length);
  assert.ok(rulesBody.reference!.upProbability >= 0 && rulesBody.reference!.upProbability <= 1);
  assert.ok(rulesBody.reference!.baseline >= 0 && rulesBody.reference!.baseline <= 1);

  // 默认按「符合后上涨概率 − 无条件基准」从高到低：连跌后必反弹的微软，排在连跌后继续阴跌的谷歌前面。
  const codes = rulesBody.results.map((hit) => hit.code);
  assert.ok(codes.includes("MSFT") && codes.includes("GOOGL"));
  assert.ok(codes.indexOf("MSFT") < codes.indexOf("GOOGL"));
  const gaps = rulesBody.results.map((hit) => hit.matched.upProbability - hit.baseline.upProbability);
  assert.deepEqual(gaps, [...gaps].sort((a, b) => b - a));
  const msft = rulesBody.results.find((hit) => hit.code === "MSFT")!;
  assert.equal(msft.matched.upProbability, 1);
  assert.ok(msft.baseline.upProbability > 0.2 && msft.baseline.upProbability < 0.3);
  const googl = rulesBody.results.find((hit) => hit.code === "GOOGL")!;
  assert.equal(googl.matched.upProbability, 0);
  assert.equal(googl.baseline.upProbability, 0);

  // 每只标的都带回「当下匹配程度」：谷歌一路阴跌，末尾正好连跌 3 日；
  // 微软的末尾三日是「跌、跌、涨」，方向已经断了。
  assert.deepEqual(googl.approach!.recent, [-1, -1, -1]);
  assert.equal(googl.approach!.trailing, 3);
  assert.equal(googl.approach!.matched, true);
  assert.deepEqual(msft.approach!.recent, [-1, -1, 1]);
  assert.equal(msft.approach!.trailing, 0);
  assert.equal(msft.approach!.matched, false);

  // 带上上涨概率阈值：只保留达标的标的，响应回显阈值；参照不随阈值变（它算的是样本达标的全体）。
  const filtered = await app.inject({ method: "GET", url: "/api/analogs/rules?n=3&h=1&dir=down&p=80" });
  assert.equal(filtered.statusCode, 200);
  const filteredBody = filtered.json() as typeof rulesBody;
  assert.equal(filteredBody.percent, 80);
  assert.ok(filteredBody.results.some((hit) => hit.code === "MSFT"));
  assert.ok(!filteredBody.results.some((hit) => hit.code === "GOOGL"));
  for (const hit of filteredBody.results) assert.ok(hit.matched.upProbability >= 0.8);
  assert.deepEqual(filteredBody.reference, rulesBody.reference);

  const one = await app.inject({ method: "GET", url: "/api/analogs/rule?code=AAPL&n=3&h=1&dir=up&m=5&mt=1" });
  assert.equal(one.statusCode, 200);
  assert.equal((one.json() as { instrument: { code: string } }).instrument.code, "AAPL");

  assert.equal((await app.inject({ method: "GET", url: "/api/analogs/rules?n=4&h=1" })).statusCode, 400);
  assert.equal((await app.inject({ method: "GET", url: "/api/analogs/rules?n=3&h=1&dir=sideways" })).statusCode, 400);
  assert.equal((await app.inject({ method: "GET", url: "/api/analogs/rules?n=3&h=1&m=999" })).statusCode, 400);
  assert.equal((await app.inject({ method: "GET", url: "/api/analogs/rules?n=3&h=1&p=101" })).statusCode, 400);
  assert.equal((await app.inject({ method: "GET", url: "/api/analogs/rule?code=ZZZZ&n=3&h=1" })).statusCode, 400);
  assert.equal((await app.inject({ method: "GET", url: "/api/analogs/rule?code=AAPL&n=3&h=2" })).statusCode, 400);

  // 每日自动回测的最新快照与历史轨迹：公开读得到。
  const runs = await app.inject({ method: "GET", url: "/api/analogs/backtests" });
  assert.equal(runs.statusCode, 200);
  assert.ok(Array.isArray((runs.json() as { runs: unknown[] }).runs));

  assert.equal((await app.inject({ method: "GET", url: "/api/admin/analogs" })).statusCode, 401);
  assert.equal((await app.inject({ method: "POST", url: "/api/admin/analogs/refresh" })).statusCode, 401);
});
