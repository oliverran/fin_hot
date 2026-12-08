-- 真实访客日（同一天同一访客至少两条事件）是报表与每日汇总共用的口径，明细表此前没有索引。
CREATE INDEX CONCURRENTLY IF NOT EXISTS analytics_events_day_visitor_idx
  ON analytics_events (day, visitor);
