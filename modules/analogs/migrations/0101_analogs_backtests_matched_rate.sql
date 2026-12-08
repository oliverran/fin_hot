-- 「以史为鉴」每日回测快照加一列：入选时所用历史相似区间的平均上涨比例（样本内，筛选当时看到的值）。
-- 可空，升级前已写入的旧行留空，页面按缺省处理。
ALTER TABLE analogs_backtests ADD COLUMN IF NOT EXISTS matched_rate double precision;
