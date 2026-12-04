// Admin API (/api/admin/*): what each back-office endpoint returns, shared by the api's admin
// functions and the admin pages. Only administrators reach it; it changes with the admin UI and is
// never a public contract. Rows mirror their SQL columns (snake_case); timestamps are ISO strings.

declare const iso: unique symbol;

/** An ISO 8601 time in a JSON body. The pages read it as a string; the api may produce it from a Date. */
export type Timestamp = string & { readonly [iso]: true };

/**
 * What the api may hand to JSON.stringify for a body of type T: a Date or an ISO string where the body
 * carries a Timestamp, everything else exactly as declared. Backend functions return `BeforeJson<AdminX>`;
 * the pages read `AdminX`.
 */
export type BeforeJson<T> = T extends Timestamp ? string | Date : T extends readonly (infer U)[] ? BeforeJson<U>[] : T extends object ? { [K in keyof T]: BeforeJson<T[K]> } : T;

export interface AdminMe {
  name: string;
  csrf: string;
  dev: boolean;
}

export interface AdminPresentationRefresh {
  revision: number;
  version: string;
  ready: boolean;
  applied: boolean;
  changed: boolean;
  reason: string | null;
  images: { before: number; after: number };
  links: { before: number; after: number };
  translation: "absent" | "reused" | "source" | "blocked";
}

export interface AdminRerun {
  step: "extract" | "analyze" | "group" | "presentation";
  preview?: boolean;
  version?: string;
}

/** Items waiting for the admin, shown on the navigation: the engine's, and the modules' under their own keys. */
export type AdminNavCounts = Partial<Record<"feedback" | "sources" | "runs", number>> & Record<string, number | undefined>;

/** One manual change (audit_log), as a history list shows it. */
export interface AdminAuditEntry {
  created_at: Timestamp;
  actor: string;
  action: string;
  reason: string | null;
  before: unknown;
  after: unknown;
}

export interface AdminAuditRow extends AdminAuditEntry {
  id: number;
  subject: string | null;
}

export interface AdminAudit {
  page: number;
  rows: AdminAuditRow[];
}

// Sources

/** Ordinary collectors may replace one another while retaining a source's identity and history. */
export const REPLACEABLE_SOURCE_KINDS = ["rss", "web_list", "json_list"] as const;
export type ReplaceableSourceKind = typeof REPLACEABLE_SOURCE_KINDS[number];

export interface AdminSourceUpdate {
  patch: Partial<Pick<AdminSource, "name" | "enabled" | "interval_minutes" | "tier" | "participation_mode" | "signal_group_id" | "first_party" | "owner_entity_id" | "site_fulltext" | "syndicate_fulltext" | "tags">> & (
    { kind?: never; config?: Record<string, unknown> } | { kind: ReplaceableSourceKind; config: Record<string, unknown> }
  );
  version: string;
  reason?: string;
}

export interface AdminSourceRow {
  id: string;
  name: string;
  kind: string;
  tier: string;
  participation_mode: string;
  enabled: boolean;
  health: string;
  fail_count: number;
  interval_minutes: number;
  last_ok_at: Timestamp | null;
  last_fetch_at: Timestamp | null;
  last_error: string | null;
  first_party: boolean;
  next_fetch_at: Timestamp | null;
  items_7d: number;
  selected_30d: number;
}

export interface AdminSources {
  page: number;
  rows: AdminSourceRow[];
  totals: { total: number; enabled: number; failing: number; degraded: number };
}

export interface AdminSource {
  id: string;
  name: string;
  kind: string;
  config: Record<string, unknown>;
  tags: string[];
  first_party: boolean;
  owner_entity_id: string | null;
  tier: string;
  participation_mode: string;
  signal_group_id: string | null;
  interval_minutes: number;
  site_fulltext: boolean;
  syndicate_fulltext: boolean;
  enabled: boolean;
  health: string;
  fail_count: number;
  last_fetch_at: Timestamp | null;
  last_ok_at: Timestamp | null;
  last_error: string | null;
  cursor: Record<string, unknown> | null;
  next_fetch_at: Timestamp | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface AdminSourceDetail {
  source: AdminSource;
  runs: Array<{
    id: number; started_at: Timestamp; finished_at: Timestamp | null; status: string; found_count: number | null; new_count: number | null; error: string | null;
    detail: { pages?: number; backlog?: number; dropped?: number; presentationFailures?: Array<{ url: string; error: string }> } | null;
  }>;
  items: Array<{ id: string; title: string; url: string; discovered_at: Timestamp; published_at: Timestamp | null; processing_state: string; selected: boolean | null; visibility: string | null; title_zh: string | null }>;
  stats: { total: number; last7d: number; selected: number };
  history: AdminAuditEntry[];
  /** Progress of the re-derivation queued after the last change of licences, tier or participation. */
  republish: Record<string, unknown> | null;
}

/** Creating a source: refused as a duplicate of an existing one, or created. */
export type AdminSourceCreated =
  | { created: false; duplicate: { id: string; name: string } }
  | { created: true; source: AdminSource };

/** A fetch without storing: what a draft or an existing source would collect now. */
export interface AdminSourcePreview {
  ms: number;
  count: number;
  items: Array<{ title: string; url: string; publishedAt: Timestamp | null; excerpt: string }>;
}

// Content and events

export interface AdminContentRow {
  id: string;
  title: string;
  url: string;
  source: string;
  discovered_at: Timestamp;
  processing_state: string;
  visibility: string | null;
  selected: boolean | null;
  score: number | null;
}

export interface AdminContentSearch {
  rows: AdminContentRow[];
}

/** The publications row of an item, as the publish step wrote it. */
export interface AdminPublication {
  article_id: string;
  analysis_id: number | null;
  revision: number;
  visibility: string;
  eligible: boolean;
  selected: boolean;
  seat: boolean;
  title: string;
  original_title: string | null;
  summary: string | null;
  reason: string | null;
  category: string | null;
  tags: string[];
  score: number | null;
  source_id: string;
  channel: string;
  first_party: boolean;
  url: string;
  published_at: Timestamp | null;
  discovered_at: Timestamp;
  timeline_at: Timestamp;
  sort_at: Timestamp | null;
  backfill: boolean;
  selected_ready_at: Timestamp | null;
  visible_after: Timestamp | null;
  body_mode: string;
  syndicate: boolean;
  indexable: boolean;
  seo_indexed_at: Timestamp | null;
  seo_excluded_at: Timestamp | null;
  story_id: number | null;
  fact_id: number | null;
  updated_at: Timestamp;
}

/** An item's whole chain: source → discoveries → revisions → judgements → publication → grouping → deliveries. */
export interface AdminContentChain {
  article: {
    id: string; source_id: string; url: string; identity_key: string; title: string; author: string | null; language: string | null;
    published_at: Timestamp | null; published_at_claim: string | null; discovered_at: Timestamp; timeline_at: Timestamp; backfill: boolean;
    body_status: string; revision: number; processing_state: string; processing_error: string | null; grouped_at: Timestamp | null; body_chars: number | null;
    source_name: string; source_kind: string; tier: string; participation_mode: string; site_fulltext: boolean; syndicate_fulltext: boolean;
  };
  discoveries: Array<{ source_id: string; via: string; discovered_at: Timestamp }>;
  revisions: Array<{ revision: number; title: string; content_hash: string | null; created_at: Timestamp }>;
  analyses: Array<{
    id: number; origin: string; model: string | null; prompt_version: string | null; input_revision: number; relevance: string | null; category: string | null;
    score: number | null; selected: boolean | null; title_zh: string | null; reason_zh: string | null; created_at: Timestamp;
    receipts: Array<{ id: number; status: string; service: string; model: string | null; cost: number | null; at: Timestamp }>;
  }>;
  publication: AdminPublication | null;
  override: { fields: Record<string, unknown>; visibility: string | null; reason: string | null; version: number; updated_by: string; updated_at: Timestamp } | null;
  ledger: Array<{ seq: number; op: string; visible_at: Timestamp; changed_at: Timestamp }>;
  membership: Array<{ fact_id: number; role: string; manual: boolean; fact_public_id: string; fact_title: string; story_id: number | null; story_public_id: string | null; story_title: string | null }>;
  decisions: Array<{ verdict: string; fact_id: number | null; story_id: number | null; receipt_id: number | null; candidates: unknown; created_at: Timestamp }>;
  deliveries: Array<{ target_key: string; dedupe_key: string; status: string; attempts: number; response: string | null; created_at: Timestamp; sent_at: Timestamp | null }>;
  history: AdminAuditEntry[];
}

// Feedback

export interface AdminFeedbackRow {
  id: number;
  content: string;
  email: string | null;
  page_url: string | null;
  /** local (viewable here until forwarded), feishu (in the internal chat), gone (could not be forwarded), or null. */
  screenshot: "local" | "feishu" | "gone" | null;
  source_hash: string;
  status: string;
  note: string | null;
  forwarded_at: Timestamp | null;
  forward_error: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
  banned: boolean;
  email_banned: boolean;
  from_source: number;
}

export interface AdminFeedback {
  page: number;
  rows: AdminFeedbackRow[];
  counts: Record<string, number>;
  bans: Array<{ source_hash: string; reason: string | null; created_by: string | null; created_at: Timestamp; expires_at: Timestamp | null }>;
}

// Runs

export interface AdminReceiptIssue {
  id: number;
  service: string;
  model: string | null;
  purpose: string;
  subject: string | null;
  status: string;
  attempts: number;
  error: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface AdminDeliveryIssue {
  id: number;
  target_key: string;
  subject_kind: string;
  subject_id: string;
  status: string;
  attempts: number;
  response: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface AdminRuns {
  checkedAt: Timestamp;
  processes: Array<{ role: string; pid: number; host: string; release: string; startedAt: Timestamp; at: Timestamp; alive: boolean }>;
  jobs: Array<{ job: string; started_at: Timestamp; finished_at: Timestamp | null; status: string; error: string | null; failed_24h: number; runs_24h: number }>;
  timeline: Array<{ id: number; job: string; started_at: Timestamp; finished_at: Timestamp | null; status: string; error: string | null }>;
  queues: Array<{ name: string; state: string; n: number; oldest: Timestamp }>;
  failedJobs: Array<{ name: string; failed: number; last: Timestamp | null; last_output: string | null }>;
  grouping: {
    waiting: number;
    needsAttention: number;
    items: Array<{ articleId: string; title: string; since: Timestamp; failed: boolean; recovery: "automatic" | "receipt" | "manual"; receiptId: number | null; error: string | null }>;
  };
  lagging: Array<{
    id: string; name: string; kind: string; health: string; fail_count: number; last_ok_at: Timestamp | null; last_fetch_at: Timestamp | null;
    next_fetch_at: Timestamp | null; interval_minutes: number; last_error: string | null;
  }>;
  receipts: { counts: Record<string, number>; issues: AdminReceiptIssue[] };
  deliveries: AdminDeliveryIssue[];
  errors: Array<{ error: string; n: number; last: Timestamp; example: string }>;
  retrying: { count: number; next: Timestamp | null };
  ingest: Array<{ client: string; kind: string; status: string; error: string | null; summary: unknown; created_at: Timestamp }>;
  /** Each module's part of the page, under its name (what its server module's admin.runs returns). */
  modules: Record<string, unknown>;
}

// Settings

export interface AdminNotifyTarget {
  key: string;
  purpose: string;
  kind: string;
  enabled: boolean;
  enabled_at: Timestamp | null;
  config_ref: string | null;
  note: string | null;
  updated_at: Timestamp;
  deliveries_7d: number;
  last_sent_at: Timestamp | null;
}

export interface AdminBudget {
  service: string;
  per_minute: number;
  per_hour: number;
  per_day: number;
  note: string | null;
  updated_at: Timestamp;
  used_day: number;
  used_hour: number;
}

export interface AdminSettings {
  contact: { wechatQr: string | null; feishuQr: string | null };
  targets: AdminNotifyTarget[];
  budgets: AdminBudget[];
}

// Models and evaluation

export interface AdminModelUsage {
  purpose: string;
  model: string | null;
  promptVersion: string | null;
  calls: number;
  ok: number;
  failed: number;
  unknown: number;
  p50: number | null;
  p95: number | null;
  tokensIn: number;
  tokensOut: number;
  actualCost: number | null;
  currency: string | null;
  estimate: { amount: number; currency: string } | null;
}

export interface AdminModels {
  days: number;
  capabilities: Array<{ key: string; label: string; env: string; defaultModel: string; vision: boolean; current: { model: string; source: "admin" | "env" | "default" }; fallback: { model: string; primaryPaused: boolean; backupPaused: boolean; nextProbeAt: string | null } | null; usage: AdminModelUsage[] }>;
  choices: Array<{ key: string; service: string; vision: boolean }>;
  history: Array<{ at: Timestamp; actor: string; subject: string; reason: string | null; before: { model: string; source: string } | null; after: { model: string; source: string } | null }>;
  benches: Array<{ id: string; label: string; sample_size: number; prompt_version: string | null; models: string[]; created_at: Timestamp }>;
}

export interface AdminSelectBenchRun {
  id: string;
  label: string;
  split: string | null;
  sample_size: number;
  prompt_version: string | null;
  models: string[];
  summary: Record<string, Record<string, number>>;
  created_at: Timestamp;
}

export interface AdminSelectBenchRuns {
  runs: Array<AdminSelectBenchRun & { imported_by: string | null; cases: number }>;
}

export interface AdminSelectBenchDecision {
  decision: "select" | "reject" | null;
  score: number | null;
  relevance: string | null;
  category: string | null;
  reason: string | null;
  error: string | null;
  receiptId: number | null;
}

export interface AdminSelectBenchCases {
  run: AdminSelectBenchRun;
  rows: Array<{ case_id: string; title: string; stratum: string | null; gold: "select" | "reject" | "either"; by_model: Record<string, AdminSelectBenchDecision> }>;
  strata: Array<{ stratum: string | null; n: number }>;
}

// Analytics (指标监控)

/** One day of the visitor trend: page views, real visitors and key entry clicks. */
export interface AdminAnalyticsDay {
  /** YYYY-MM-DD, Beijing. */
  day: string;
  views: number;
  /** Visitor ids with at least two events that day; a single-hit id counts as machine traffic and is left out of every number. */
  visitors: number;
  clicks: number;
}

/** One row of a view ranking: what was opened and how many real visitors did, as in AdminAnalyticsDay. */
export interface AdminAnalyticsRank {
  /** The page address, or the section's group name. */
  key: string;
  views: number;
  /** Real visitors only, as in AdminAnalyticsDay. */
  visitors: number;
}

/** One row of the key entry clicks: the entry's label; counts real visitor-days only, as in AdminAnalyticsDay. */
export interface AdminAnalyticsEntry {
  key: string;
  clicks: number;
  /** Real visitors only, as in AdminAnalyticsDay. */
  visitors: number;
}

export interface AdminAnalytics {
  /** The window the page asked for, in days (1..365). */
  days: number;
  /** Today so far, read live from the detail table. */
  today: AdminAnalyticsDay;
  /** One row per day in the window, oldest first; a day with no data still appears. */
  trend: AdminAnalyticsDay[];
  clients: Array<{ key: string; views: number; clicks: number; opens: number; visitors: number }>;
  clientDays: number;
  /** Pages by address, most viewed first. */
  pages: AdminAnalyticsRank[];
  /** Sections by the group computed from the address, most viewed first. */
  modules: AdminAnalyticsRank[];
  /** Key entries by their label, most clicked first. */
  entries: AdminAnalyticsEntry[];
  /** What the site itself is doing: the process, the api, the models, the queues and collection. */
  ops: AdminAnalyticsOps;
}

// Analytics · operations

/** One day of requests: how many, how many failed and how slow (p95 is estimated from latency buckets). */
export interface AdminAnalyticsHttpDay {
  /** YYYY-MM-DD, Beijing. */
  day: string;
  requests: number;
  errors: number;
  msAvg: number;
  msP95: number;
}

/** One route of the slow-route ranking, by the address the router matched, over the whole window. */
export interface AdminAnalyticsHttpRoute {
  /** The route pattern, or "未匹配" for an address no route took. */
  key: string;
  requests: number;
  errors: number;
  msAvg: number;
  msP95: number;
  msMax: number;
}

export interface AdminAnalyticsHttp {
  /** Today so far. */
  today: Omit<AdminAnalyticsHttpDay, "day">;
  /** One row per day in the window, oldest first. */
  trend: AdminAnalyticsHttpDay[];
  /** Routes by requests, most first. */
  routes: AdminAnalyticsHttpRoute[];
}

/** The api process that answered the page (read live, not stored). */
export interface AdminAnalyticsProcess {
  pid: number;
  uptimeSec: number;
  rssMb: number;
  heapUsedMb: number;
  /** Percent of one core over the last sample interval. */
  cpuPercent: number;
  /** How late the last sample interval ran, in milliseconds. */
  loopLagMs: number;
  /** The host's one-minute load average. */
  load1: number;
}

/** One day of model calls. */
export interface AdminAnalyticsModelDay {
  day: string;
  calls: number;
  failed: number;
  cost: number;
}

/** One purpose × model row of the model ranking. */
export interface AdminAnalyticsModelRow {
  purpose: string;
  model: string;
  calls: number;
  failed: number;
  msP95: number;
  cost: number;
}

export interface AdminAnalyticsModels {
  calls: number;
  failed: number;
  cost: number;
  /** The currency the actual-cost receipts were priced in, when they name one. */
  currency: string | null;
  tokensIn: number;
  tokensOut: number;
  msP95: number;
  trend: AdminAnalyticsModelDay[];
  rows: AdminAnalyticsModelRow[];
}

/** One queue's backlog, as pg-boss holds it now. */
export interface AdminAnalyticsQueue {
  name: string;
  state: string;
  n: number;
  oldest: string | null;
}

export interface AdminAnalyticsJobs {
  /** Jobs waiting, retrying or running. */
  backlog: AdminAnalyticsQueue[];
  trend: Array<{ day: string; runs: number; failed: number }>;
}

export interface AdminAnalyticsCollect {
  runs: number;
  failed: number;
  /** Articles the fetches found. */
  found: number;
  /** Articles they had not seen before. */
  fresh: number;
  trend: Array<{ day: string; runs: number; failed: number; found: number; fresh: number }>;
}

/** What the site is doing, for the operations half of the analytics page. */
export interface AdminAnalyticsOps {
  /** When the page read this. */
  checkedAt: string;
  process: AdminAnalyticsProcess;
  http: AdminAnalyticsHttp;
  models: AdminAnalyticsModels;
  jobs: AdminAnalyticsJobs;
  collect: AdminAnalyticsCollect;
}

// Costs (费用看板)

/** One day of spending, in Beijing days: what each channel was asked and what it cost. */
export interface AdminCostDay {
  /** YYYY-MM-DD, Beijing. */
  day: string;
  calls: number;
  failed: number;
  tokensIn: number;
  tokensOut: number;
  tokensCached: number;
  cost: number;
}

/**
 * One channel: where a paid request's key came from, as the receipt's `service` records it
 * ("llm" for the deployment's own LLM_*, "deepseek", "dashscope", …). The key is read from
 * `apiKeyEnv`, so two keys of the same provider show as two channels.
 */
export interface AdminCostChannel {
  service: string;
  /** The environment variable the channel's key is read from, when a registered model names one. */
  apiKeyEnv: string | null;
  baseUrlEnv: string | null;
  calls: number;
  ok: number;
  failed: number;
  unknown: number;
  tokensIn: number;
  tokensOut: number;
  tokensCached: number;
  /** Calls the provider did not price and no row of service_prices covers. */
  unpriced: number;
  /** What was recorded or estimated for the channel, in `currency`. */
  cost: number;
  currency: string | null;
}

/** One model of a channel, for the drill-down under it. */
export interface AdminCostModel {
  service: string;
  model: string;
  calls: number;
  ok: number;
  failed: number;
  unknown: number;
  tokensIn: number;
  tokensOut: number;
  tokensCached: number;
  unpriced: number;
  cost: number;
  currency: string | null;
}

export interface AdminCosts {
  /** The window the page asked for, in days (1..365). */
  days: number;
  /** Whether every paid request in the window has a price (recorded or from service_prices). */
  totals: { calls: number; failed: number; tokensIn: number; tokensOut: number; tokensCached: number; unpriced: number; cost: number; currency: string | null };
  /** One row per day in the window, oldest first; a day with no data still appears. */
  trend: AdminCostDay[];
  /** Channels by cost, dearest first. */
  channels: AdminCostChannel[];
  /** Service × model rows by cost, dearest first. */
  models: AdminCostModel[];
}

// Opportunities (投资机会)

/** 一个标的：A 股或美股，代码与名称都取自真实清单（A 股全量 + 美股大盘白名单）。 */
export interface AdminOpportunitySymbol {
  code: string;
  name: string;
  market: "cn" | "us";
  /** 一句话说明，可省略。 */
  note?: string;
}

/** 一条依据：报道的标题、原文地址、发布日期（YYYY-MM-DD，北京）与发布方名称。 */
export interface AdminOpportunityEvidence {
  title: string;
  url: string;
  /** YYYY-MM-DD, Beijing. */
  date: string;
  /** 发布方名称，用于标注来源与判断是否交叉印证。 */
  source: string;
}

/** 一条机会卡片：方向、标题、分块的分析、标的与依据。读者页与后台共用同一份数据。 */
export interface AdminOpportunityCard {
  id: number;
  /** 方向：偏多 / 偏空 / 中性（页面上统一说「观察」）。 */
  direction: "bullish" | "bearish" | "neutral";
  title: string;
  /** 结论：一句话判断。 */
  summary: string;
  /** 前因与催化。 */
  catalyst: string;
  /** 逻辑链条。 */
  logic: string;
  /** 后续观察点。 */
  watch: string;
  /** 风险。 */
  risk: string;
  symbols: AdminOpportunitySymbol[];
  evidence: AdminOpportunityEvidence[];
  /** 写出这条机会的模型名。 */
  model: string | null;
  createdAt: Timestamp;
}

/** 某一天的机会。 */
export interface AdminOpportunityDay {
  /** YYYY-MM-DD, Beijing. */
  date: string;
  cards: AdminOpportunityCard[];
}

export interface AdminOpportunities {
  /** The window the page asked for, in days (1..90). */
  days: number;
  /** 窗口内最近一次生成的时间；还没有结果时是 null。 */
  updatedAt: Timestamp | null;
  /** 窗口内的卡片总数。 */
  total: number;
  /** 按日期倒序，当天内按生成顺序。 */
  items: AdminOpportunityDay[];
}

/** 手动重跑（POST /api/admin/opportunities/run）的结果。 */
export interface AdminOpportunityRun {
  /** 重跑的日期（YYYY-MM-DD，北京）。 */
  date: string;
  /** 写入了几条。 */
  written: number;
  /** 写出这些机会的模型名。 */
  model: string | null;
}

// Model evaluation (评测前沿)

/** 一次对比运行里的一个模型：前台画图要用的质量指标、每条样本的估算成本与延迟。 */
export interface AdminModelEvalPoint {
  model: string;
  /** 这个模型走的渠道（site/models.ts 的 service），用来对单价；认不出就是 null。 */
  service: string | null;
  /** 金标里真正参与判定的条数（「either」不计）。 */
  decisive: number;
  accuracy: number;
  coverage: number;
  completeAccuracy: number;
  precision: number;
  recall: number;
  f1: number;
  selectedRate: number;
  goldSelectRate: number;
  errors: number;
  tokensIn: number;
  tokensOut: number;
  avgLatencyMs: number;
  /** 每条样本的估算成本（元）；该渠道没有单价就是 null。 */
  costPerCase: number | null;
  currency: string | null;
}

export interface AdminModelEvalRun {
  id: string;
  label: string;
  split: string | null;
  sampleSize: number;
  promptVersion: string | null;
  createdAt: Timestamp;
}

export interface AdminModelEval {
  /** 当前展示的运行；还没有任何运行时是 null。 */
  run: AdminModelEvalRun | null;
  /** 可切换的运行，按时间倒序。 */
  runs: AdminModelEvalRun[];
  points: AdminModelEvalPoint[];
  /** 成本口径与缺价的说明，页面直接照抄。 */
  note: string;
}

// Analogs (以史为鉴)

/** 一只本模块自抓的标的（美股个股、部分 A 股宽基）的日线在库里的覆盖情况。 */
export interface AdminAnalogStock {
  code: string;
  name: string;
  /** 腾讯接口代码（usAAPL.OQ、sh000016），用来核对取到的是哪一家的行情。 */
  tencent: string;
  /** 库里已有的交易日数。 */
  days: number;
  /** 最早 / 最晚的交易日（YYYY-MM-DD）；还没有数据时是 null。 */
  first: string | null;
  last: string | null;
}

/** 后台「以史为鉴」页：本模块自抓日线在库里的覆盖。 */
export interface AdminAnalogs {
  /** 最近一次落库的时间（ISO）；还没有数据时是 null。 */
  updatedAt: Timestamp | null;
  stocks: AdminAnalogStock[];
}

/** 手动刷新（POST /api/admin/analogs/refresh）的结果。 */
export interface AdminAnalogRefresh {
  /** 刷新的标的数。 */
  stocks: number;
  /** 写入的日线条数。 */
  bars: number;
}
