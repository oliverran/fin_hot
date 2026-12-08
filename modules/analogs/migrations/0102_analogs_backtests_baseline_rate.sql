-- 「以史为鉴」每日回测快照加一列：同期全历史无条件上涨比例（样本外对照，判断命中率是否偏离常态）。
-- 可空，升级前已写入的旧行留空，页面按缺省处理。
ALTER TABLE analogs_backtests ADD COLUMN IF NOT EXISTS baseline_rate double precision;
