-- 6 Dec 2026: ISBN in the Book Master, and the Amazon order upload.
-- Additive only: stage and live share this database.

-- ISBN, as typed (hyphens kept). Two books cannot share one: compared on the digits alone.
ALTER TABLE books ADD COLUMN isbn TEXT;
CREATE UNIQUE INDEX ux_books_isbn ON books (upper(regexp_replace(isbn, '[^0-9Xx]', '', 'g'))) WHERE isbn IS NOT NULL AND isbn <> '';

-- The status the marketplace shows for an order ("Shipped - Returning to Seller"), from the latest upload.
ALTER TABLE sales ADD COLUMN platform_status TEXT;

-- ISBNs from "Booklist - ISBN - Nalla Malayalam" (the new edition for Part 1, Part 2 and the bundle). A book that already
-- has an ISBN keeps it.
UPDATE books b SET isbn = v.isbn
FROM (VALUES
  ('NMP1OCT2026', '978-81-686875-0-9'),
  ('NMP2OCT2026', '978-81-686875-1-6'),
  ('NMCOMBOOCT2026', '978-81-686875-2-3'),
  ('KVS1AKSHOCT2026', '978-81-985402-7-0'),
  ('KVS1MAMOCT2026', '978-81-985402-3-2'),
  ('KVS1MIMAOCT2026', '978-81-985402-4-9'),
  ('KVS1CHANGOCT2026', '978-81-985402-6-3'),
  ('KVS2PPOCT2026', '978-81-988156-8-2'),
  ('KVS2KNKOCT2026', '978-81-995007-2-3'),
  ('KVS2DOLOCT2026', '978-81-988156-0-6'),
  ('KGTHUMBIDEC2026', '978-81-995007-3-0'),
  ('KGPOOVADIDEC2026', '978-81-995007-5-4'),
  ('KVS1BUNDLEOCT2026', '978-81-985402-5-6'),
  ('KVS2BUNDLEOCT2026', '978-81-995007-4-7'),
  ('KVS3BUNDLENOV2026', '978-81-686875-4-7'),
  ('KVS123BUNDLENOV2026', '978-81-686875-3-0'),
  ('LOONIDEC2026', '978-81-686875-6-1')  -- Looni Enna Poochadaivam, added in the Book Master on 6 Dec 2026
) AS v(sku, isbn)
WHERE lower(b.sku) = lower(v.sku) AND (b.isbn IS NULL OR b.isbn = '')
  AND NOT EXISTS (SELECT 1 FROM books o WHERE upper(regexp_replace(o.isbn, '[^0-9Xx]', '', 'g')) = upper(regexp_replace(v.isbn, '[^0-9Xx]', '', 'g')));
