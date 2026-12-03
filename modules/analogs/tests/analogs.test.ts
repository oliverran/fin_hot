// 以史为鉴模块的算法、取数与对外接口。
// 算法只用收盘价：相似度用皮尔逊相关系数挑历史区间，统计其后 H 日收涨的比例，并与全历史基准并列。
// 取数覆盖腾讯美股响应解析与首次补齐的翻页；接口验证公开读得到、参数不合法回 400、后台未登录回 401。
// 全程不访问任何外部服务：腾讯响应与翻页都用本地假数据，库只用本模块自己的 analogs_quotes。
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { buildApp } from "../../../apps/api/src/app.ts";
import { closeDb, sql } from "@aihot/backend/db";
import { installModules } from "@aihot/backend/modules";
import { analyze, pearson, type Bar } from "../backend/analog.ts";
import { backfillUsBars, coverage, parseUsBars, type UsBar } from "../backend/us-stocks.ts";
import { US_STOCKS } from "../universe.ts";
import analogs from "../server.ts";

installModules([analogs]);
const app = await buildApp();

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

before(async () => {
  await sql`DELETE FROM analogs_quotes WHERE code = 'AAPL'`;
  const bars = periodic(40);
  await sql`INSERT INTO analogs_quotes ${sql(bars.map((bar) => ({ code: "AAPL", trade_date: bar.date, close: bar.close, source: "test" })))}`;
});

after(async () => {
  await sql`DELETE FROM analogs_quotes WHERE code = 'AAPL'`;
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
  assert.equal(analyze(periodic(5), 3, 1, 5), null);
  assert.equal(analyze(periodic(30).map((bar) => ({ ...bar, close: 100 })), 3, 1, 5), null);
});

test("找得到照抄进来的那段历史：相关系数为 1，排在最前", () => {
  const bars = seeded(7, 60);
  // 把当前窗口的收盘形状原样抄到更早的一段上。
  const template = bars.slice(56, 60).map((bar) => bar.close);
  template.forEach((close, k) => { bars[10 + k] = { ...bars[10 + k]!, close }; });

  const result = analyze(bars, 3, 1, 5);
  assert.ok(result);
  assert.equal(result.matches[0]!.start, bars[10]!.date);
  assert.equal(result.matches[0]!.date, bars[13]!.date);
  assert.ok(result.matches[0]!.correlation > 0.999999);
});

test("相似区间互不重叠、样本量与基准口径自洽", () => {
  const bars = periodic(30);
  const result = analyze(bars, 3, 1, 5);
  assert.ok(result);
  assert.ok(result.matches.length > 0 && result.matches.length <= 5);
  assert.equal(result.asOf, bars.at(-1)!.date);
  assert.equal(result.windowStart, bars[bars.length - 4]!.date);

  // 挑出的区间两两至少隔开 window + horizon 个交易日。
  const at = new Map(bars.map((bar, i) => [bar.date, i]));
  const picks = result.matches.map((match) => at.get(match.date)!);
  for (let i = 0; i < picks.length; i++) {
    for (let j = i + 1; j < picks.length; j++) {
      assert.ok(Math.abs(picks[i]! - picks[j]!) >= result.window + result.horizon);
    }
  }

  // 匹配样本：条数与上涨数对得上；基准样本：每个能看满 H 日的交易日都算一个。
  assert.equal(result.matched.count, result.matches.length);
  assert.equal(result.matched.up, result.matches.filter((match) => match.forward > 0).length);
  assert.equal(result.baseline.count, bars.length - result.window - result.horizon);
});

test("腾讯美股响应解析：取前复权收盘价，坏行整页报错", () => {
  const ok = parseUsBars(
    { data: { "usAAPL.OQ": { qfqday: [["2024-01-02", "185", "185.5", "186", "184", "1000"]] } } },
    "usAAPL.OQ",
  );
  assert.deepEqual(ok, [{ date: "2024-01-02", close: 185.5 }]);
  // 没有该代码的数据时当作空页，不是错误。
  assert.deepEqual(parseUsBars({ data: { "usAAPL.OQ": {} } }, "usAAPL.OQ"), []);
  // 坏行不能悄悄丢掉，否则会被误判成历史末页而停止翻页。
  assert.throws(() => parseUsBars({ data: { "usAAPL.OQ": { day: [["2024-13-99", "1", "1"]] } } }, "usAAPL.OQ"));
  // 前复权价非正（送转/拆股后早期价格穿透到零或负）只跳过该行，不阻塞其余数据。
  assert.deepEqual(
    parseUsBars(
      { data: { "usTSM.N": { qfqday: [["2024-01-02", "1", "0"], ["2024-01-03", "1", "-5"], ["2024-01-04", "1", "100"]] } } },
      "usTSM.N",
    ),
    [{ date: "2024-01-04", close: 100 }],
  );
});

test("首次补齐：先给起始取一页，再带结束日期逐页往回翻", async () => {
  const oldest = isoDay(361);
  const pages: UsBar[] = Array.from({ length: 640 }, (_, i) => ({ date: isoDay(1000 - i), close: 100 + i }));
  const older: UsBar[] = Array.from({ length: 10 }, (_, i) => ({ date: isoDay(360 - i), close: 50 + i }));
  const calls: Array<{ start?: string; end?: string; count: number }> = [];
  const fetchBars = async (_code: string, opts: { start?: string; end?: string; count: number }) => {
    calls.push(opts);
    return calls.length === 1 ? pages : older;
  };

  const bars = await backfillUsBars("usX", fetchBars);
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

test("后台覆盖情况：按清单列出每只美股个股的日线", async () => {
  const out = await coverage();
  assert.equal(out.stocks.length, US_STOCKS.length);
  const apple = out.stocks.find((stock) => stock.code === "AAPL");
  assert.equal(apple?.days, 40);
  assert.ok(out.updatedAt);
});

test("接口：公开读得到，参数不合法回 400，后台未登录回 401", async () => {
  const list = await app.inject({ method: "GET", url: "/api/analogs/instruments" });
  assert.equal(list.statusCode, 200);
  assert.ok((list.json() as { instruments: Array<{ code: string }> }).instruments.some((item) => item.code === "AAPL"));

  const open = await app.inject({ method: "GET", url: "/api/analogs?code=AAPL&n=3&h=1" });
  assert.equal(open.statusCode, 200);
  assert.equal(open.headers["cache-control"], "no-store");
  const body = open.json() as { instrument: { code: string }; result: { matches: unknown[]; baseline: { count: number } } | null };
  assert.equal(body.instrument.code, "AAPL");
  assert.ok(body.result);
  assert.equal(body.result!.baseline.count, 40 - 3 - 1);
  assert.ok(body.result!.matches.length > 0);

  assert.equal((await app.inject({ method: "GET", url: "/api/analogs?code=ZZZZ&n=3&h=1" })).statusCode, 400);
  assert.equal((await app.inject({ method: "GET", url: "/api/analogs?code=AAPL&n=4&h=1" })).statusCode, 400);
  assert.equal((await app.inject({ method: "GET", url: "/api/analogs?code=AAPL&n=3&h=2" })).statusCode, 400);

  assert.equal((await app.inject({ method: "GET", url: "/api/admin/analogs" })).statusCode, 401);
  assert.equal((await app.inject({ method: "POST", url: "/api/admin/analogs/refresh" })).statusCode, 401);
});
