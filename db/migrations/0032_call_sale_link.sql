-- 18 Dec 2026: a tele-sales order is linked to the call that led to it, even when it is entered from Sales.
-- The order counts as that call's conversion (calls.sale_id), and the customer's waiting follow-ups are completed by
-- the order (calls.followup_done_sale), so nobody is called again about a book they have just bought.
-- Orders entered since 1 Dec 2026 are linked here too, so this month's Tele-sales report is right.
ALTER TABLE calls ADD COLUMN followup_done_sale INTEGER REFERENCES sales(id);
CREATE INDEX ix_calls_followup_done_sale ON calls(followup_done_sale) WHERE followup_done_sale IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_calls_customer ON calls(customer_id);

DO $$
DECLARE s RECORD; c_id INTEGER;
BEGIN
  FOR s IN SELECT x.id, x.customer_id, x.salesperson_id, x.sale_date FROM sales x
      WHERE x.channel = 'Tele-sales' AND x.status <> 'Cancelled' AND x.sale_date >= '2026-12-01' AND x.customer_id IS NOT NULL
      ORDER BY x.sale_date, x.id LOOP
    -- The last call to this customer by the same sales person in the 30 days up to the order.
    IF NOT EXISTS (SELECT 1 FROM calls WHERE sale_id = s.id) THEN
      SELECT id INTO c_id FROM calls
        WHERE customer_id = s.customer_id AND salesperson_id = s.salesperson_id AND sale_id IS NULL
          AND call_date <= s.sale_date AND call_date >= to_char(s.sale_date::date - 30, 'YYYY-MM-DD')
        ORDER BY called_at DESC, id DESC LIMIT 1;
      IF c_id IS NOT NULL THEN UPDATE calls SET sale_id = s.id, updated_at = now_iso() WHERE id = c_id; END IF;
    END IF;
    UPDATE calls SET followup_done_sale = s.id, updated_at = now_iso()
      WHERE customer_id = s.customer_id AND followup_date IS NOT NULL AND followup_done_by IS NULL AND followup_done_sale IS NULL
        AND call_date <= s.sale_date;
  END LOOP;
END $$;
