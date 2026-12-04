// 费用看板与「模型与评测」页按单价把服务商没有回传费用的调用（llm 这一路写的就是 null）估成钱。
// 这里写入本部署各渠道的初始单价，幂等：已有的行不动（人工改过的单价不被覆盖）。
// 数字是目录价；阿里云百炼的 qwen 忙时（北京时间 08:00–22:00）更贵、闲时更低，改单价请直接 UPDATE service_prices。
// 可重跑：node --env-file=.env modules/costs/scripts/seed-prices.ts
// 线上：docker exec -i aihot-api-1 node --env-file=.env modules/costs/scripts/seed-prices.ts
import { closeDb, sql } from "@aihot/backend/db";

interface PriceRow {
  service: string;
  /** 空字符串是该渠道的通用行，没有精确匹配时用它。 */
  model: string;
  input: number;
  /** 命中前缀缓存的输入单价；不知道该价时留空，估算时退回输入价。 */
  cached: number | null;
  output: number;
}

const PRICES: PriceRow[] = [
  // 默认模型（site/models.ts 的 `default`，读 LLM_*）：腾讯云 TokenHub 上的 hy4-flash。
  // 目录价；2026-11-30 12:00 前有 50% 限时折扣，折扣期内实际约为目录价的一半。
  { service: "llm", model: "hy4-flash", input: 0.5, cached: 0.02, output: 2 },
  { service: "llm", model: "", input: 0.5, cached: 0.02, output: 2 },
  // DeepSeek 官方直连：同一款 V4.1-Flash，缓存价便宜十倍。
  { service: "deepseek", model: "deepseek-flash", input: 2, cached: 0.04, output: 8 },
  { service: "deepseek", model: "", input: 2, cached: 0.04, output: 8 },
  // 阿里云百炼上的 qwen 系列，宽召回/写作步骤用它。
  { service: "dashscope", model: "qwen3.7-flash", input: 0.2, cached: 0.04, output: 0.8 },
  { service: "dashscope", model: "qwen3.8-flash", input: 0.8, cached: null, output: 2.7 },
  // 百炼上的 DeepSeek V4.1-Flash（评测对照用）。按忙时目录价（输入 2、缓存命中 0.04、输出 8），闲时减半。
  { service: "dashscope", model: "deepseek-v4.1-flash", input: 2, cached: 0.04, output: 8 },
  { service: "dashscope", model: "deepseek-v4.1-flash-1017", input: 2, cached: 0.04, output: 8 },
  // 评测对照用的另两个百炼模型：DeepSeek-V4-Pro 与 GLM-5.3，都是华北2（北京）目录价。
  { service: "dashscope", model: "deepseek-v4-pro", input: 12, cached: 1, output: 24 },
  { service: "dashscope", model: "glm-5.3", input: 8, cached: 2, output: 28 },
  // MiniMax（OpenAI 兼容）。
  { service: "minimax", model: "MiniMax-M3.1-Flash", input: 1, cached: 0.1, output: 4 },
  { service: "minimax", model: "", input: 1, cached: 0.1, output: 4 },
  // 评测对照用的 TokenHub 与百炼模型（site/models.ts 的 kimi-k3.1-pro、minimax-m3.1-flash-llm、qwen4-max）。
  // TokenHub 的 minimax-m3.1-flash 与官方同一款，沿用官方单价。kimi-k3.1-pro、qwen4-max 平台不回传价格，
  // 这里按同档旗舰的目录价估算，准确价请直接 UPDATE service_prices。
  { service: "llm", model: "kimi-k3.1-pro", input: 4, cached: 0.4, output: 16 },
  { service: "llm", model: "minimax-m3.1-flash", input: 1, cached: 0.1, output: 4 },
  { service: "dashscope", model: "qwen4-max", input: 2.4, cached: null, output: 9.6 },
  // 评测对照用的 MiniMax M4（site/models.ts 的 minimax-m4-low/high/max）。官方国际 API 目录价
  // $0.80 / $3.10 输入输出、$0.05 缓存命中，按约 7.1 折人民币；三档同一个模型同一价。
  { service: "minimax", model: "MiniMax-M4", input: 5.7, cached: 0.35, output: 22 },
];

let added = 0;
for (const p of PRICES) {
  const inserted = await sql`
    INSERT INTO service_prices (service, model, currency, input_per_mtok, cached_per_mtok, output_per_mtok)
    VALUES (${p.service}, ${p.model}, 'CNY', ${p.input}, ${p.cached}, ${p.output})
    ON CONFLICT (service, model) DO NOTHING RETURNING service`;
  added += inserted.length;
}
console.log(`service_prices: ${added} added, ${PRICES.length - added} already there`);
await closeDb();
