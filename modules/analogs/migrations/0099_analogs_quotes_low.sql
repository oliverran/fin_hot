-- 以史为鉴的日线补上最低价：画 K 线要用。存量行只有收盘价，这一列为空。
ALTER TABLE analogs_quotes ADD COLUMN IF NOT EXISTS low numeric(14, 4);
