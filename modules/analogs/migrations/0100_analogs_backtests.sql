CREATE TABLE IF NOT EXISTS analogs_backtests (
  run_date date PRIMARY KEY,
  "window" integer NOT NULL,
  horizon integer NOT NULL,
  percent integer NOT NULL,
  tolerance numeric(4, 1) NOT NULL,
  min_matches integer NOT NULL,
  instruments integer NOT NULL,
  range_start date,
  range_end date,
  days integer NOT NULL,
  picks integer NOT NULL,
  hits integer NOT NULL,
  rate double precision NOT NULL,
  mean_forward double precision NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
