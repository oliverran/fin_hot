-- 报表按天窗口只看浏览或点击，明细表此前只能全表扫。
CREATE INDEX CONCURRENTLY IF NOT EXISTS analytics_events_day_kind_idx
  ON analytics_events (day, kind);
