CREATE TABLE IF NOT EXISTS analogs_quotes (
  code text NOT NULL,
  trade_date date NOT NULL,
  close numeric(14, 4) NOT NULL,
  source text NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (code, trade_date)
);
