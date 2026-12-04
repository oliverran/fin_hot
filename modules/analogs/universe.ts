// 以史为鉴的标的清单。
// 宽基指数与美股个股在这里列明；A 股个股不写死名单，改用编年史已经同步进 chronicle_quotes 的那批
// （source 为提供方口径的行），名称从同一份公司快照取，这样编年史的名单增减会自动跟过来。
// 模块之间不能相互 import，所以清单与读数在各自模块里各留一份。
import { readFile } from "node:fs/promises";
import path from "node:path";
import { config } from "@aihot/backend/config";
import { sql } from "@aihot/backend/db";

export type Market = "cn" | "us";
export type Kind = "index" | "stock";

export interface Instrument {
  /** 对外标识，也是序列在库里的代码（美股个股用不带交易所后缀的代码）。 */
  code: string;
  name: string;
  market: Market;
  kind: Kind;
  /**
   * 本模块自抓日线的腾讯接口代码（美股个股 usAAPL.OQ、部分 A 股宽基 sh000016）；
   * 留空表示走站内已有的行情库（编年史与 historyofmarket 数据集，见 backend/series.ts）。
   */
  tencent?: string;
}

/** 编年史写入 A 股个股日线时记的来源；据此把「已同步的个股」从库里的指数行中挑出来。 */
const STOCK_SOURCE = "tushare";

/** A 股宽基指数：编年史按腾讯写法同步进 chronicle_quotes；末尾三只库里没有，由本模块自抓。 */
const CN_INDICES: readonly Instrument[] = [
  { code: "sh000001", name: "上证综指", market: "cn", kind: "index" },
  { code: "sz399001", name: "深证成指", market: "cn", kind: "index" },
  { code: "sh000300", name: "沪深 300", market: "cn", kind: "index" },
  { code: "sh000905", name: "中证 500", market: "cn", kind: "index" },
  { code: "sz399006", name: "创业板指", market: "cn", kind: "index" },
  { code: "sh000688", name: "科创 50", market: "cn", kind: "index" },
  { code: "sh000016", name: "上证 50", market: "cn", kind: "index", tencent: "sh000016" },
  { code: "sh000852", name: "中证 1000", market: "cn", kind: "index", tencent: "sh000852" },
  { code: "sz399303", name: "国证 2000", market: "cn", kind: "index", tencent: "sz399303" },
];

/** 美股宽基与板块指数：读 historyofmarket 数据集，历史比腾讯接口长得多（见 backend/series.ts）。 */
const US_INDICES: readonly Instrument[] = [
  { code: "us-sp500", name: "标普 500", market: "us", kind: "index" },
  { code: "us-nasdaq", name: "纳斯达克综合", market: "us", kind: "index" },
  { code: "us-ndx", name: "纳斯达克 100", market: "us", kind: "index" },
  { code: "us-sox", name: "费城半导体", market: "us", kind: "index" },
  { code: "us-xlk", name: "美股科技", market: "us", kind: "index" },
  { code: "us-xlf", name: "美股金融", market: "us", kind: "index" },
  { code: "us-xlp", name: "美股必需消费", market: "us", kind: "index" },
  { code: "us-xly", name: "美股可选消费", market: "us", kind: "index" },
  { code: "us-mag7", name: "美股七巨头", market: "us", kind: "index" },
];

/** 知名美股 50 只：腾讯美股接口要交易所后缀（.OQ 纳斯达克、.N 纽交所），逐只验证过。 */
export const US_STOCKS: readonly Instrument[] = [
  // 科技与半导体
  { code: "AAPL", name: "苹果", market: "us", kind: "stock", tencent: "usAAPL.OQ" },
  { code: "MSFT", name: "微软", market: "us", kind: "stock", tencent: "usMSFT.OQ" },
  { code: "GOOGL", name: "谷歌", market: "us", kind: "stock", tencent: "usGOOGL.OQ" },
  { code: "AMZN", name: "亚马逊", market: "us", kind: "stock", tencent: "usAMZN.OQ" },
  { code: "META", name: "Meta", market: "us", kind: "stock", tencent: "usMETA.OQ" },
  { code: "NVDA", name: "英伟达", market: "us", kind: "stock", tencent: "usNVDA.OQ" },
  { code: "AVGO", name: "博通", market: "us", kind: "stock", tencent: "usAVGO.OQ" },
  { code: "TSM", name: "台积电", market: "us", kind: "stock", tencent: "usTSM.N" },
  { code: "AMD", name: "超威半导体", market: "us", kind: "stock", tencent: "usAMD.OQ" },
  { code: "QCOM", name: "高通", market: "us", kind: "stock", tencent: "usQCOM.OQ" },
  { code: "MU", name: "美光", market: "us", kind: "stock", tencent: "usMU.OQ" },
  { code: "INTC", name: "英特尔", market: "us", kind: "stock", tencent: "usINTC.OQ" },
  { code: "AMAT", name: "应用材料", market: "us", kind: "stock", tencent: "usAMAT.OQ" },
  { code: "ORCL", name: "甲骨文", market: "us", kind: "stock", tencent: "usORCL.N" },
  { code: "CRM", name: "赛富时", market: "us", kind: "stock", tencent: "usCRM.N" },
  { code: "ADBE", name: "Adobe", market: "us", kind: "stock", tencent: "usADBE.OQ" },
  { code: "NFLX", name: "奈飞", market: "us", kind: "stock", tencent: "usNFLX.OQ" },
  { code: "SMCI", name: "超微电脑", market: "us", kind: "stock", tencent: "usSMCI.OQ" },
  { code: "TSLA", name: "特斯拉", market: "us", kind: "stock", tencent: "usTSLA.OQ" },
  { code: "IBM", name: "IBM", market: "us", kind: "stock", tencent: "usIBM.N" },
  // 金融
  { code: "JPM", name: "摩根大通", market: "us", kind: "stock", tencent: "usJPM.N" },
  { code: "BAC", name: "美国银行", market: "us", kind: "stock", tencent: "usBAC.N" },
  { code: "GS", name: "高盛", market: "us", kind: "stock", tencent: "usGS.N" },
  { code: "MS", name: "摩根士丹利", market: "us", kind: "stock", tencent: "usMS.N" },
  { code: "V", name: "维萨", market: "us", kind: "stock", tencent: "usV.N" },
  { code: "MA", name: "万事达", market: "us", kind: "stock", tencent: "usMA.N" },
  { code: "AXP", name: "美国运通", market: "us", kind: "stock", tencent: "usAXP.N" },
  { code: "WFC", name: "富国银行", market: "us", kind: "stock", tencent: "usWFC.N" },
  // 医药
  { code: "LLY", name: "礼来", market: "us", kind: "stock", tencent: "usLLY.N" },
  { code: "UNH", name: "联合健康", market: "us", kind: "stock", tencent: "usUNH.N" },
  { code: "JNJ", name: "强生", market: "us", kind: "stock", tencent: "usJNJ.N" },
  { code: "PFE", name: "辉瑞", market: "us", kind: "stock", tencent: "usPFE.N" },
  { code: "ABBV", name: "艾伯维", market: "us", kind: "stock", tencent: "usABBV.N" },
  { code: "MRK", name: "默沙东", market: "us", kind: "stock", tencent: "usMRK.N" },
  { code: "TMO", name: "赛默飞世尔", market: "us", kind: "stock", tencent: "usTMO.N" },
  // 消费
  { code: "WMT", name: "沃尔玛", market: "us", kind: "stock", tencent: "usWMT.N" },
  { code: "COST", name: "好市多", market: "us", kind: "stock", tencent: "usCOST.OQ" },
  { code: "KO", name: "可口可乐", market: "us", kind: "stock", tencent: "usKO.N" },
  { code: "PG", name: "宝洁", market: "us", kind: "stock", tencent: "usPG.N" },
  { code: "MCD", name: "麦当劳", market: "us", kind: "stock", tencent: "usMCD.N" },
  { code: "HD", name: "家得宝", market: "us", kind: "stock", tencent: "usHD.N" },
  { code: "NKE", name: "耐克", market: "us", kind: "stock", tencent: "usNKE.N" },
  { code: "PEP", name: "百事", market: "us", kind: "stock", tencent: "usPEP.OQ" },
  // 能源、工业与其他
  { code: "XOM", name: "埃克森美孚", market: "us", kind: "stock", tencent: "usXOM.N" },
  { code: "CVX", name: "雪佛龙", market: "us", kind: "stock", tencent: "usCVX.N" },
  { code: "CAT", name: "卡特彼勒", market: "us", kind: "stock", tencent: "usCAT.N" },
  { code: "BA", name: "波音", market: "us", kind: "stock", tencent: "usBA.N" },
  { code: "GE", name: "通用电气", market: "us", kind: "stock", tencent: "usGE.N" },
  { code: "DIS", name: "迪士尼", market: "us", kind: "stock", tencent: "usDIS.N" },
  { code: "T", name: "AT&T", market: "us", kind: "stock", tencent: "usT.N" },
];

/** 本模块自抓日线的标的：美股个股与编年史库里没有的 A 股宽基，日线写在 analogs_quotes（见 backend/quotes.ts）。 */
export const SELF_FETCHED: readonly Instrument[] = [...CN_INDICES, ...US_INDICES, ...US_STOCKS].filter((item) => item.tencent);

/** 清单缓存十分钟：够跟上编年史每天一次的同步，又不必每次分析请求都读一遍快照。 */
const CACHE_MS = 10 * 60 * 1000;
let cached: { at: number; list: readonly Instrument[] } | null = null;

/** 全部标的，按「A 股 → 美股、指数 → 个股」排。 */
export async function instruments(): Promise<readonly Instrument[]> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.list;
  const list = [...CN_INDICES, ...(await cnStocks()), ...US_INDICES, ...US_STOCKS];
  cached = { at: Date.now(), list };
  return list;
}

/** 编年史已同步的 A 股个股：名称从同名公司快照取，读不到就退回代码。 */
async function cnStocks(): Promise<Instrument[]> {
  const rows = await sql<Array<{ code: string }>>`
    SELECT DISTINCT code FROM chronicle_quotes WHERE source = ${STOCK_SOURCE} ORDER BY code`;
  if (rows.length === 0) return [];
  const names = await companyNames();
  return rows.map((row) => ({ code: row.code, name: names.get(row.code) ?? row.code, market: "cn" as const, kind: "stock" as const }));
}

/** 编年史的公司快照（<dataDir>/chronicle/companies.json）→ 代码到名称。 */
async function companyNames(): Promise<Map<string, string>> {
  try {
    const raw = JSON.parse(await readFile(path.join(config.dataDir, "chronicle", "companies.json"), "utf8")) as {
      records?: Array<{ code?: string; name?: string }>;
    };
    return new Map((raw.records ?? []).flatMap((r) => (r.code && r.name ? [[r.code, r.name] as const] : [])));
  } catch {
    return new Map();
  }
}
