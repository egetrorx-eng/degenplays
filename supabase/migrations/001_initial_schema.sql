-- Signals detected from Discord
CREATE TABLE IF NOT EXISTS signals (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token_address TEXT NOT NULL,
  token_symbol  TEXT NOT NULL,
  token_name    TEXT NOT NULL,
  chain         TEXT NOT NULL DEFAULT 'solana',
  source_channel TEXT NOT NULL,
  source_message_id TEXT NOT NULL UNIQUE,
  mentioned_by  TEXT NOT NULL,
  raw_message   TEXT,
  detected_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Open / closed positions
CREATE TABLE IF NOT EXISTS positions (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  signal_id         UUID REFERENCES signals(id),
  token_address     TEXT NOT NULL,
  token_symbol      TEXT NOT NULL,
  token_name        TEXT NOT NULL,
  chain             TEXT NOT NULL DEFAULT 'solana',
  entry_price_usd   NUMERIC NOT NULL,
  current_price_usd NUMERIC NOT NULL DEFAULT 0,
  quantity_tokens    NUMERIC NOT NULL,
  remaining_tokens   NUMERIC NOT NULL,
  cost_basis_usd    NUMERIC NOT NULL,
  current_value_usd  NUMERIC NOT NULL DEFAULT 0,
  unrealized_pnl_pct NUMERIC NOT NULL DEFAULT 0,
  realized_pnl_usd   NUMERIC NOT NULL DEFAULT 0,
  status            TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'partially_closed', 'closed')),
  take_profit_tiers JSONB NOT NULL DEFAULT '[]',
  stop_loss_pct     NUMERIC NOT NULL DEFAULT 20,
  opened_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at         TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Individual trade orders (buys and sells)
CREATE TABLE IF NOT EXISTS trades (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  position_id     UUID REFERENCES positions(id),
  token_address   TEXT NOT NULL,
  token_symbol    TEXT NOT NULL,
  chain           TEXT NOT NULL DEFAULT 'solana',
  direction       TEXT NOT NULL CHECK (direction IN ('buy', 'sell')),
  amount_usd      NUMERIC NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'submitted', 'filled', 'failed', 'cancelled')),
  tx_hash         TEXT,
  price_at_execution NUMERIC,
  nansen_order_id TEXT,
  filled_at       TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Portfolio snapshots for historical tracking
CREATE TABLE IF NOT EXISTS portfolio_snapshots (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  total_value_usd    NUMERIC NOT NULL,
  cash_balance_usd   NUMERIC NOT NULL,
  open_position_count INT NOT NULL DEFAULT 0,
  total_realized_pnl NUMERIC NOT NULL DEFAULT 0,
  snapshot_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_positions_status ON positions(status);
CREATE INDEX IF NOT EXISTS idx_positions_token ON positions(token_address);
CREATE INDEX IF NOT EXISTS idx_trades_position ON trades(position_id);
CREATE INDEX IF NOT EXISTS idx_trades_status ON trades(status);
CREATE INDEX IF NOT EXISTS idx_signals_token ON signals(token_address);
CREATE INDEX IF NOT EXISTS idx_signals_detected ON signals(detected_at DESC);
