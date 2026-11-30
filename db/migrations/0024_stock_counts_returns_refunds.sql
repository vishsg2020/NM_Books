-- Monthly stock count (30 Nov 2026). Dispatch counts the shelf on the phone (a blind count: the app's figure is not shown);
-- the Admin or a Manager checks the differences and saves them as stock movements. One count is open at a time.
CREATE TABLE stock_counts (
  id            SERIAL PRIMARY KEY,
  started_at    TEXT NOT NULL DEFAULT now_iso(),
  started_by    INTEGER NOT NULL REFERENCES users(id),
  status        TEXT NOT NULL DEFAULT 'Counting' CHECK (status IN ('Counting', 'Checking', 'Saved', 'Cancelled')),
  sent_at       TEXT,
  sent_by       INTEGER REFERENCES users(id),
  confirmed_at  TEXT,
  confirmed_by  INTEGER REFERENCES users(id),
  note          TEXT,
  -- what the save did, for the list of past counts
  books         INTEGER NOT NULL DEFAULT 0,
  missing       INTEGER NOT NULL DEFAULT 0,
  extra         INTEGER NOT NULL DEFAULT 0,
  damaged       INTEGER NOT NULL DEFAULT 0,
  value_change  NUMERIC(12,2) NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX ux_stock_counts_open ON stock_counts((1)) WHERE status IN ('Counting', 'Checking');
ALTER TABLE stock_counts ENABLE ROW LEVEL SECURITY;

-- One line per single book. `last_movement_id` is the newest stock movement when the book was counted, so orders sent
-- while counting are allowed for: the shelf is compared with the stock as it stood at that moment.
CREATE TABLE stock_count_lines (
  count_id          INTEGER NOT NULL REFERENCES stock_counts(id) ON DELETE CASCADE,
  book_id           INTEGER NOT NULL REFERENCES books(id),
  good              INTEGER CHECK (good >= 0),
  damaged           INTEGER NOT NULL DEFAULT 0 CHECK (damaged >= 0),
  counted_at        TEXT,
  counted_by        INTEGER REFERENCES users(id),
  last_movement_id  INTEGER NOT NULL DEFAULT 0,
  recount           BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (count_id, book_id)
);
ALTER TABLE stock_count_lines ENABLE ROW LEVEL SECURITY;

-- Returns with refunds (30 Nov 2026). Dispatch records the books that came back on a dispatched or delivered order;
-- the Admin or a Manager confirms the refund. The refund covers the price paid for the returned books; delivery and
-- COD charges are kept unless the parcel was never delivered.
ALTER TABLE sales ADD COLUMN returned_amount INTEGER NOT NULL DEFAULT 0 CHECK (returned_amount >= 0);
ALTER TABLE sales ADD COLUMN refunded_amount INTEGER NOT NULL DEFAULT 0 CHECK (refunded_amount >= 0);
ALTER TABLE sales ADD CONSTRAINT sales_refund_le_received CHECK (refunded_amount <= amount_received);
ALTER TABLE sales ADD CONSTRAINT sales_returned_le_total CHECK (returned_amount <= total_amount);

CREATE TABLE sale_returns (
  id             SERIAL PRIMARY KEY,
  sale_id        INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  received_on    TEXT NOT NULL,
  reason         TEXT NOT NULL,
  note           TEXT,
  amount         INTEGER NOT NULL CHECK (amount >= 0),   -- price paid for the returned books (and charges, when included)
  charges        BOOLEAN NOT NULL DEFAULT false,         -- delivery and COD charges given back too
  refund_due     INTEGER NOT NULL DEFAULT 0 CHECK (refund_due >= 0),
  refund_status  TEXT NOT NULL CHECK (refund_status IN ('Waiting', 'Refunded', 'No refund')),
  closed_note    TEXT,                                   -- why there is no refund, when the Admin closes it without one
  user_id        INTEGER NOT NULL REFERENCES users(id),
  created_at     TEXT NOT NULL DEFAULT now_iso()
);
CREATE INDEX ix_sale_returns_sale ON sale_returns(sale_id);
CREATE INDEX ix_sale_returns_waiting ON sale_returns(refund_status) WHERE refund_status = 'Waiting';
ALTER TABLE sale_returns ENABLE ROW LEVEL SECURITY;

CREATE TABLE sale_return_items (
  return_id  INTEGER NOT NULL REFERENCES sale_returns(id) ON DELETE CASCADE,
  item_id    INTEGER NOT NULL REFERENCES sale_items(id) ON DELETE CASCADE,
  qty        INTEGER NOT NULL CHECK (qty > 0),
  damaged    INTEGER NOT NULL DEFAULT 0 CHECK (damaged >= 0 AND damaged <= qty),
  amount     INTEGER NOT NULL CHECK (amount >= 0),
  PRIMARY KEY (return_id, item_id)
);
ALTER TABLE sale_return_items ENABLE ROW LEVEL SECURITY;

CREATE TABLE refunds (
  id           SERIAL PRIMARY KEY,
  sale_id      INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  return_id    INTEGER REFERENCES sale_returns(id) ON DELETE SET NULL,
  amount       INTEGER NOT NULL CHECK (amount > 0),
  method       TEXT NOT NULL CHECK (method IN ('UPI', 'Bank Transfer', 'Cash', 'Other')),
  refunded_on  TEXT NOT NULL,
  reference    TEXT,
  note         TEXT,
  user_id      INTEGER NOT NULL REFERENCES users(id),
  created_at   TEXT NOT NULL DEFAULT now_iso()
);
CREATE INDEX ix_refunds_sale ON refunds(sale_id);
CREATE INDEX ix_refunds_date ON refunds(refunded_on);
ALTER TABLE refunds ENABLE ROW LEVEL SECURITY;
