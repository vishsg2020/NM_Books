-- "Other titles" (30 Nov 2026): any book that is not in the Book Master is sold on the Other titles entry, with its
-- name typed on the sale line and any price. Such entries are not counted in stock (books.no_stock).
ALTER TABLE books ADD COLUMN no_stock BOOLEAN NOT NULL DEFAULT false;
UPDATE books SET no_stock = true WHERE upper(sku) = 'OTHER';
ALTER TABLE sale_items ADD COLUMN title TEXT CHECK (title IS NULL OR length(title) BETWEEN 1 AND 120);
-- A sale may carry several Other titles lines, one per typed name.
ALTER TABLE sale_items DROP CONSTRAINT IF EXISTS sale_items_sale_id_book_id_key;
CREATE UNIQUE INDEX ux_sale_items_line ON sale_items (sale_id, book_id, lower(COALESCE(title, '')));
