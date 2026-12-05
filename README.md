# Nalla Malayalam — Book Inventory & Sales

A web app for the book business: Book Master, stock, sales across Tele-sales / Online / Onsite, payments and customers, with one login per employee.

Built from *Nalla Malayalam – Book Inventory & Sales Management BA v1.0*. It follows the same stack and conventions as the School Management app (`../../SchoolManagment/nm-school`), and shares its look.

**This is Phase 1 (Core System)** from section 15 of the BA document, plus the small part of Phase 2 that the stock rules cannot work without (order status up to dispatch, and payments against an order). What is and is not built is listed in section 6.

---

## 1. Quick start

Requires Node.js 20 or later.

```bash
npm install
cp .env.example .env          # then set INITIAL_ADMIN_EMAIL and INITIAL_ADMIN_PASSWORD
npm start                     # http://localhost:3000
```

On first start the app creates the first Admin from the two `INITIAL_ADMIN_*` variables. Remove the password from `.env` after that. The Admin then adds everyone else under **Users**.

**Try it with sample data** (fictional customers, kept in a separate local database):

```bash
npm run seed:demo
LOCAL_DB_DIR=data/demo-pg npm start
# admin@ / manager@ / tele@ / online@ / onsite@ / dispatch@ / viewer@demo.local — password: demo-password
```

**Run the tests:** `npm test`

---

## 2. Architecture

| Layer | Choice |
|---|---|
| Server | Node.js + Express 5 |
| Database | PostgreSQL. Supabase in production (`DATABASE_URL`); a built-in local Postgres in `./data/pg` for development, no install needed |
| Hosting | Netlify: static UI from `public/`, the API as one Netlify Function. Migrations run on deploy |
| Auth | bcrypt passwords; a random session token in an httpOnly SameSite cookie, only its hash stored |
| Frontend | Plain ES modules, no build step, self-hosted fonts, strict Content-Security-Policy |

### Stage and live (written down 2 Dec 2026)

| | Live | Stage |
|---|---|---|
| Address | https://nm-books.netlify.app | https://stage--nm-books.netlify.app |
| Built from | branch `main` (Netlify production) | branch `stage` (Netlify branch deploy) |
| Build | `npm test && npm run migrate` | the same |
| Database | the one Supabase project (`DATABASE_URL` for Production) | **the same database** (`DATABASE_URL` for Branch deploys) |

Because the two share one database:
- anything entered on stage is real data; try new screens on stage under **Demo time** (the practice copy);
- a stage deploy runs its new migrations on the live database straight away, before live has the code. So every migration must keep the live code working: add tables and columns, never rename or drop something live still uses in the same step.

From stage to live:
1. Commit on `stage`, push it; Netlify builds the stage site (tests, then migrations).
2. Check the change on the stage site at desktop and phone width (Demo time for anything that saves).
3. Merge `stage` into `main` on GitHub (a pull request, or a fast-forward merge) and push `main`.
4. Netlify builds live; the tests run again and the migrations find nothing new to apply. A failing test stops the deploy and live stays as it was.
5. To undo, Netlify → Deploys → publish the previous live deploy (code only: migrations stay; restore data from a backup if one went wrong).


```
server.js               local entry point (loads .env, opens DB, applies migrations, creates first Admin)
netlify/functions/api.js  the same Express app as a Netlify Function
db/migrations/*.sql     numbered schema migrations (never edit an applied one; add a new file)
src/db.js               pg adapter (? and @name placeholders), transactions
src/auth.js             login, sessions, throttling
src/access.js           roles & access: areas, defaults, perm(area) check
src/stock.js            the ONE place stock figures change
src/audit.js            audit trail helper (old/new values, user, time, reason)
src/demo.js             Demo time: the practice copy (schema "demo"), the per-request switch, start/stop/reset, sample data
src/routes/*.js         users, books, inventory, customers, sales (+ sales-create), dashboard
public/                 the web app (index.html, styles.css, js/core.js, js/app.js, js/pages/*)
scripts/                seed-demo.js, migrate.js, backup.js, restore.js, bootstrap.js, load-env.js
test/acceptance.test.js API acceptance tests
```

Deployment is the same as the school app: create a Supabase project, set `DATABASE_URL` (Transaction pooler, port 6543) and the `INITIAL_ADMIN_*` variables in Netlify, and deploy. Use a **separate** Supabase project or database from the school app.

**Security:** every API route checks the role on the server; state-changing calls need JSON plus an `X-Requested-With` header (CSRF defence); strict CSP; login throttling; deactivating a user or changing their role ends their sessions; row-level security blocks Supabase's public Data API.

**Sign-ins (29 Nov 2026).** A sign-in lasts while it is used: each use renews it (at most once an hour, `sessions.last_used_at`, migration 0022) and it ends after **30 days** without use (`SESSION_DAYS`, default 30; the cookie lasts as long). Signing out, a password change (the person's own: their other devices; one set by the Admin: everywhere), deactivation, a role change, or **Sign out everywhere** end it at once. Settings → Users → Edit shows on how many devices someone is signed in and when last used, with **Sign out everywhere** (`POST /api/users/:id/sign-out-everywhere`, audited; allowed during Demo time). Change password shows the person's own devices with **Sign out my other devices** (`GET /api/me/sessions`, `POST /api/me/sign-out-others`).

**Single sign-in through NM Office (30 Nov 2026, contract version 1).** On only when both `NM_OFFICE_URL` (NM Office's address, no slash at the end) and `NM_OFFICE_SSO_KEY` (Books' key from NM Office's `npm run sso:keys`; server only, never in the browser or in chat) are set — in Netlify for stage and live, in `.env` on your own computer. Then:
- Not signed in → the browser goes to `NM_OFFICE_URL/sso/start?app=books&back=/#/<page>`. NM Office sends it to `/sso?ticket=…&back=…` (Netlify rewrites `/sso` to the API). The server exchanges the one-time pass (`POST /api/ext/v1/sso/exchange`, `Authorization: Bearer <key>`, `X-Requested-With: nm-app`), finds the **active Books login with that email** (letter case ignored; none → "You have no access to this app. Ask the Owner.", no login is created), starts a Books session that ends when NM Office's does (`sessions.nm_session_id`, `nm_expires_at`, `nm_checked_at`, `nm_check_after`, migration 0026) and goes to `back` (a path inside Books, else `/`). A used, old or Online school pass shows "This sign-in link has expired" with Sign in again. The pass is never logged or kept.
- Following: at most every `check_after_seconds` one request asks `POST /api/ext/v1/sso/session`. Valid → the new end date is stored and the cookie extended. `valid: false`, or an email that no longer matches the login → the Books session ends (the app sends the browser to NM Office again). Could not check → kept, tried again at the next request, never past the stored end.
- Sign out in Books also calls `POST /api/ext/v1/sso/signout`. Roles, logins and Roles & access stay Books' own; NM Office never sends a role.
- Books' own email-and-password page stays at **`/#/sign-in`** (and after signing out, under "Sign in with a Books password"). Sessions started there are not followed and keep the 30-day rule above.
- `src/sso.js`, `/sso` and `GET /api/sso` in `src/app.js`, the check in `src/auth.js`. Tests run a small pretend NM Office.



**Demo time (29 Nov 2026).** For training or showing the app, the Admin turns on **Settings → General → Demo time** (it asks to confirm first). While it is on, the whole app, for everyone, works on a practice copy kept in its own Postgres schema, `demo`, in the same database; nothing done then reaches the real data. A yellow striped **DEMO TIME** band shows on every page (with **Stop demo** for the Admin), and every API response carries `X-Demo-Time: on|off`, so open pages switch over at once when it starts or stops. It stays on until the Admin stops it.
- How the switch works (`src/demo.js`): during Demo time each query of a request runs in a transaction that begins with `SET LOCAL search_path TO demo` — that schema only, so a table missing there is an error, never the real table. This works through Supabase's transaction pooler and on the local database. An `AsyncLocalStorage` holds which data the request uses; the routes get a db that follows it (`switchableDb`). Practice queries cost a few extra round trips each.
- Always the real data: signing in and sessions, `/api/me`, Users, Roles & access (both locked for changes during Demo time, HTTP 423), the Demo time controls, the theme. A customer's own feedback link keeps saving to the real data; a link made during a demo opens the practice copy, with a "Practice link" band.
- The practice copy is built by the same migrations (`applyMigrations(pool, dir, log, { schema: 'demo' })`, run by `npm run migrate` on deploy and by `server.js`). Starting checks it is the practice copy (`current_schema()` is `demo`, and a `demo_marker` settings row exists there and not in the real data) and refuses otherwise. The first start fills it: the real Book Master, pack contents, prices, costs, coupons and settings, with made-up customers (phone numbers 90000 001xx), orders on every channel with stock and payments that add up, calls, a follow-up list and two feedback answers (one agreed for the website). Every start brings in everyone's login (no passwords) and the access rules. It carries on from one demo to the next; **Reset practice data** empties it and fills the sample again. Start, stop and reset are in the real audit log (`demo_time_started`, `demo_time_stopped`, `demo_data_reset`); the state is the `demo_time` settings row.

---

## 3. Roles

One role per person: **Admin, Manager, Tele-sales, Online, Onsite, Dispatch, Report Viewer**. The Admin sets what each role can do in **Settings → Roles & access**: for each area, — (hidden), **View** (see, no changes) or **Edit** (see and change). The server checks this on every request (`src/access.js`, `perm(area)`: a GET needs View, anything else Edit); the menu shows only the areas a role can view, a page the role cannot view says "You do not have access", and a view-only page says so and hides its change buttons. The grid is saved in `settings` (key `role_access`) with an optional reason, and each change goes to the audit log. **Reset to defaults** puts back the table below.

Defaults (the access each role had before Roles & access, plus the Report Viewer):

| Area | Admin | Manager | Tele-sales | Online | Onsite | Dispatch | Report Viewer |
|---|---|---|---|---|---|---|---|
| Dashboard | Edit | View | View (own) | View (own) | View (own) | View | View |
| Sales & payments (record, pay, cancel) | Edit | Edit | Edit (own) | Edit (own) | Edit (own) | View (own) | — |
| Dispatch (order status, daily dispatch report) | Edit | Edit | — | — | — | Edit | — |
| Delivery check (call customers after dispatch) | Edit | Edit | — | — | — | Edit | View |
| Customers | Edit | Edit | Edit | Edit | Edit | — | — |
| Online uploads (website and Amazon files) | Edit | Edit | — | Edit | — | — | — |
| Calls (and the tele-sales report) | Edit | Edit | Edit | — | — | — | — |
| Book Master | Edit | View | View | View | View | View | — |
| Stock | Edit | View | — | — | — | — | — |
| Stock count | Edit | Edit | — | — | — | Edit | — |
| Costs & profit | Edit | View | — | — | — | — | — |
| Reports (trends, tele-sales and dispatch reports, to read) | Edit | View | — | — | — | — | View |
| Insights | Edit | View | View | — | — | — | View |
| Prices & links (prices on every platform, coupons, links to share) | Edit | View | View | View | View | — | View |
| Corrections (change a saved sale or payment, remove a call, merge customers) | Admin only, fixed | | | | | | |
| Users, roles & Settings | Admin only, fixed | | | | | | |

"Own" for Online and Onsite is fixed by role: they see their own channel's sales and dashboard figures. **Tele-sales** has its own choice under Sales and Customers in the grid (27 Nov 2026, default **Own only**): *Own only* is the orders where they are the sales person or that they entered, and the customers they sold to, called, or put in a follow-up list they made (and only their own follow-up lists); *Whole channel* is every Tele-sales order and every customer. With Own only, a full 10-digit number typed in Customers → Search still finds someone else's customer, with the basics only (name, district, last order and with whom), and Log a call or Record a sale makes them theirs too. Saved in settings key `role_scopes`; changes go into the audit log as "Tele-sales · Customers (whose)". **Old order-sheet names**: the imports made an inactive placeholder login for each name in the old sheets (Megha, Ajil, …). Settings → Users → Edit a login → *Old order-sheet name* moves that name's old orders and calls to the login, so they count as theirs ("Not recorded" is not offered); it is logged and shown under the login in the Users list. Dispatch sees the orders not yet completed. Admin and Report Viewer see every record, like the Manager. A few reads stay open to everyone signed in because every form needs them (the book list, the dropdown lists, your own account). Nobody can change their own role; changing someone's role or making them inactive signs them out at once; there is always at least one active Admin.

Every sale, payment, stock movement and change records the employee who made it.

---

## 4. How the business rules are implemented

| BA rule | Implementation |
|---|---|
| Book selection comes from the Book Master | Sale lines hold a `book_id`; the server rejects unknown or inactive books. |
| Stock is reserved when an order is confirmed | Saving a Tele-sales or Online sale (or an Onsite *order*) adds to `reserved`. Available = in store − reserved. |
| Physical stock is deducted on dispatch | Moving an order to **Dispatched** deducts `on_hand` and uses up the reservation, exactly once even if two people click together. |
| Completed onsite sales deduct stock immediately | Onsite sale with **Books handed over now** ticked is saved as Completed and deducts at once. |
| Cancelled orders release reserved stock | Cancelling (before dispatch, reason required) releases the reservation. |
| Returns update stock after verification | Dispatch records **Record a return** on the order (30 Nov 2026): good copies go back into stock, damaged ones are written off. A loose return can still be recorded as **Stock returned** under stock movements. |
| Every stock movement has a history | `stock_movements` has one row per change with before/after figures; a test checks stock always equals the sum of its history. |
| No separate stock per school / bookstore | There is one stock pool. Onsite locations are fields on the sale. |
| Multiple books per sale; automatic totals | Line total, total, balance and payment status are calculated in the form and again on the server. |
| Sales linked to customers | With a contact number, the customer is found or created. Numbers match regardless of spaces, `+91` or a leading 0. |
| Multiple payments per order | Each payment is its own record against the order; the amount received is their sum. |
| No duplicate sales | A one-time key stops double clicks saving twice. The same Website/Amazon Order ID cannot be entered twice. |
| Customer figures use actual purchase history | First/last purchase, orders, total and outstanding are calculated from the sales, never stored. Cancelled orders do not count. |
| Audit trail | Books, customers, users and sales keep a change history with old and new values. |

---

## 5. Decisions that need your confirmation

I chose a sensible default for each. All are easy to change.

1. **Overselling is blocked.** An order cannot reserve more copies than are available; the form shows the available number. If you want to take back-orders, this needs a "back-order" state.
2. **Prices are whole rupees.** No paise.
3. **Unit price can be changed on a sale** (for discounts and school rates). It starts at the Book Master price. There is no separate discount field.
4. **Tele-sales needs a contact number and address.** Online needs Platform and Order ID; the contact number is optional. Onsite needs location type and name.
5. **No contact number means no customer record.** The name stays on the sale (typical for Amazon and exhibition walk-ins).
6. **An existing customer keeps their stored name** when a new sale uses the same number with a different name. Empty address/location are filled in.
7. **Sales cannot be edited after saving.** Cancel and re-enter. Payments and status can be updated. Say if you want line editing.
8. **Cancelling does not refund.** Payments on a cancelled order stay on record; refunds are handled outside the app for now.
9. **Dispatched or completed sales cannot be cancelled.** Books that come back are recorded with **Record a return** on the order.
10. **COD** orders start with nothing received and show as COD until a payment is recorded.
11. **Admin manages stock; the Manager only views it**, as in the BA role table.
12. **Sales team members see every sale in their channel**, not only their own; their dashboard shows their own figures.
13. **Payment methods:** UPI, Bank Transfer, COD, Cash, Card, Other.

---

## 6. Scope

**Built (Phase 1):** login and access control · Book Master · inventory with movement history · sales entry for all three channels · customer database with purchase and payment history · payments against orders · order status through to delivery · role-based dashboard · audit trail.

**Not built yet:**

- **Phase 2:** tele-sales call records and follow-ups · onsite visits without a sale · full dispatch module (courier, tracking number, dispatch dashboard) · collection reports · daily team reports
- **Phase 3:** manager dashboard trends and filters · customer purchase analysis ("bought A, not B") · Excel exports and the 17 reports
- **Phase 4:** Google Sheets / Excel / CSV import of historical sales

---

## 7. Real products and the old order sheet

**Sets and combos.** A Book Master entry is either a single book or a set/combo. A set has its own price and a list of the books inside it; it holds no stock itself. Selling a set reserves and deducts each book inside.

**Real product list.** `scripts/catalogue.js` holds the confirmed products (Nalla Malayalam Part 1 and 2, the combo, KVS1/2/3 sets with their story books, KVS Combo, and "Other titles"). Single story-book prices (₹98 / ₹95) and the four KVS3 titles are placeholders: edit them in the Book Master.

**Importing the old Google Sheets orders** (stop the app first when using the built-in local database):

```bash
npm run import:orders -- "/path/to/Nalla Malayalam Orders-2.xlsx" --dry-run   # summary only, saves nothing
npm run import:orders -- "/path/to/Nalla Malayalam Orders-2.xlsx"             # import
```

Each order becomes a Tele-sales sale, Delivered and fully paid, with "Verified By" as the sales person (created as an inactive user). Customers are created by phone number. Rows repeated in the sheet are skipped, and running the import again skips what is already in. **Imported orders never change stock** and cannot be cancelled or moved. The book text as written and any tracking ID are kept in the sale's remarks.

**Tele-sales calls.** Calls page: log a call starting from the contact number (statuses: Answered, Not Answered, Busy, Switched Off, Wrong Number; outcomes: Interested, Not Interested, Follow-up, Sale), a list of follow-ups to make, and each person's call history. **The next date follows the call (30 Nov 2026):** Not Answered, Busy, Switched Off (and any status added in Settings) hide the outcome and show **Call again on**, filled in with tomorrow (it can be changed or cleared); Wrong Number has no outcome and no date; Answered + Not Interested or Sale has no date; Answered + Follow-up or Interested needs a date. Answered + Interested has an optional **🔥 Hot lead** tick (`calls.hot_lead`, migration 0023): hot leads come first in Follow-ups to make and carry a badge in the calls lists. The server applies the same rules (`nextStep` in `src/routes/calls.js`), also when a call is corrected. A call to a new number creates a **lead**, which becomes a customer on the first purchase. A call with outcome Sale opens the sale form and links the sale to the call. The Tele-sales report (Daily / Weekly / Monthly / Custom, or one row per sales person) is calculated from the call and sale records.

**Other titles (30 Nov 2026).** The Book Master entry with SKU `OTHER` ("Other titles") stands for any book that is not in the Book Master. On Record a sale (and the Admin's Edit sale) choosing it opens a *Which book?* box under the line, with the names typed before as suggestions (`/api/sales/other-titles`); the price box starts empty and must be filled in (any amount, ₹0 included). A sale can have several Other titles lines, one per name. The name is kept on the line (`sale_items.title`; the unique book-per-sale rule is now book + name) and shown wherever the book appears: the sale, the Sales list, bills, labels, WhatsApp order messages, the customer's page, follow-up lists and delivery checks. Reports by book keep them together as "Other titles". The entry is **not counted in stock** (`books.no_stock`, migration 0025): no stock check, no reservation or dispatch, no returns into stock, no stock count line, no low-stock warning, and no manual stock movement.

**Monthly stock count (30 Nov 2026).** Books → **Stock count** (area `stockcount`: Admin, Manager and Dispatch by default). From the 1st of each month the Dashboard and the page remind until that month's count is saved. Anyone with the area starts a count: one line per active single book (sets have no stock of their own). Dispatch types the shelf count on the phone, good and damaged copies; it is a **blind count** (the counting screen never gets the app's figure) and each number is saved as it is typed. *Print a blank count sheet* (`/print.html?count=<id>`) is for counting on paper. **Send for checking** needs every book counted. Only the **Admin or a Manager** sees the check: each book is compared with the stock as it stood when it was counted (each line keeps the newest stock movement of its book at that moment, so orders sent while counting are allowed for), with the value at printing cost or at MRP. They can send books back for a recount, cancel the count, or **Confirm and save**: differences become *Stock adjustment* movements (*Opening stock* for a book with no history), damaged copies *Damaged stock*, each noted "Stock count <month>". Tables `stock_counts`, `stock_count_lines` (migration 0024). `src/routes/stockcount.js`, `public/js/pages/stockcount.js`.

**Returns with refunds (30 Nov 2026).** On a dispatched, delivered or completed order, **Record a return** (area Dispatch): copies that came back per line and how many of those are damaged, the date and the reason (Customer returned; Not delivered — came back from the courier; Wrong book sent; Damaged in transit; Other, with a note). A set comes back as the books inside it: good copies *Stock returned*, damaged ones *Stock returned* then *Damaged stock*. The order keeps its total; `sales.returned_amount` is the price paid for the returned books, plus the delivery and COD charges when ticked (once per order; ticked by itself for "Not delivered"). What the customer owes is what they kept: kept = total − returned, held = received − refunded, balance = kept − held, refund due = held − kept. A return with money to give back waits for the **Admin or a Manager** (Dashboard and Sales → Payment → *Refund to confirm*): **Refund** (amount, UPI / Bank Transfer / Cash / Other, date, reference; at most the money held) or **No refund** with a note. The Admin can remove a refund with a reason; its return waits again. Collections (Dashboard, Tele-sales report, Sales totals) count a refund as money going out on its date. Books on an order with returns can no longer be changed. Tables `sale_returns`, `sale_return_items`, `refunds`, columns `sales.returned_amount`, `sales.refunded_amount` (migration 0024). `src/routes/returns.js`.

**Backups and restore (2 Dec 2026).** `npm run backup` exports every table in `public` (found automatically, parents first; sign-in sessions and the Demo time copy left out) with the list of applied migrations, to one JSON file (`src/backup.js`). The GitHub workflow `.github/workflows/backup.yml` runs it every night at 20:17 UTC (1:47 AM IST) and keeps each file 90 days as a private artifact. `node scripts/restore.js <file> [--wipe]` puts a backup back in one transaction: the target must have the same migrations, it refuses a database with data unless `--wipe`, ids carry on after the restored ones, and sessions are cleared. A test restores a backup into a fresh database.

**Migrations over real data (2 Dec 2026).** A test builds a database at migration 0010 and another at 0020, puts rows in every table that exists then (`test/support/fill.js`: values follow each column's type, CHECK list and foreign key), runs the remaining migrations (and the Demo time copy), and checks that no rows are lost and the sales are unchanged. The one deliberate delete (0014 empties `book_prices`) is allowed for. A migration that only works on an empty database fails the deploy.

**Feedback links can be switched off (2 Dec 2026).** `feedback.switched_off_at` / `switched_off_by` (migration 0027). The customer's page lists every link sent (`feedback_links` in `GET /api/customers/:id`); the Admin calls `POST /api/feedback/:id/switch-off` or `/switch-on` (audit trail). A switched-off link answers 410 `{ off: true }` on every public call and the page shows a short polite note; a new request makes a new link (switched-off ones are never reused). `/f/…` and `/api/public/feedback/…` send `X-Robots-Tag: noindex, nofollow` locally too (Netlify sends `noindex` on every page).

**NM Office button on the password page (2 Dec 2026).** With single sign-in set up, `/#/sign-in` shows **Sign in with NM Office** above the password form (`renderLogin` in `public/js/app.js`); it starts the NM Office sign-in with `back` set to the page the person was on (the app's home from the sign-in page itself). Without the settings the page is unchanged.

**Counts in the menu (2 Dec 2026).** `GET /api/menu-counts` (`src/routes/counts.js`) returns, for the signed-in person, only the items they can act on (Edit) with something waiting: `calls` (follow-ups due today or overdue; own unless a wide role), `delivery` (to call, from the Delivery check overview, now `overview()` in `src/routes/delivery.js`), `customers` (website reviews waiting; Admin and Manager), `sales` (refunds to confirm; Admin and Manager), `stockcount` (due, books left to count or sent back, or waiting to be checked for Admin and Manager), `webimport` (upload due), `packing` (orders waiting to pack; Dispatch edit) and `cod` (COD orders sent more than 4 days ago and unpaid; Dispatch edit). The menu fetches it on every page open and after `nm:changed`.

**View only, checked in every area (3 Dec 2026).** Every page was opened with a role set to View in all areas: change buttons were already hidden everywhere except Customers, where *WhatsApp the customers shown*, the customer's *WhatsApp* button and *Name is correct* now need Edit. `route()` in `public/js/app.js` reads `/api/me` again on every page open and redraws the menu when the role's access changed, so a Roles & access change reaches people already signed in on their next page open (the server keeps the grid up to 5 seconds).

**Hot leads only (3 Dec 2026).** `GET /api/calls?hot=1` and `GET /api/calls/followups?hot=1` keep calls with `hot_lead = 1`; the Calls page has a *Hot leads* filter (kept in the address, like the others) that narrows both the list and Follow-ups to make. Fix found on the way: the Dashboard's trends loader wrote its own filters into the address after the person had already moved to another page, wiping that page's first filter; it now only does so while the Dashboard is shown. The follow-up time (`followup_time` → `calls.followup_at`) was already built on 30 Nov 2026.

**Targets & bonus (3 Dec 2026).** Tables `targets` (user, month, orders, set_by) and `awards` (given or passed over, unique per person, month and kind), migration 0028; the plan in settings `bonus_plan` (start month 2026-12, default 350, steps, extras, 30 overdue days). Logic in `src/targets.js`: an order counts when its sales person is the person, it was placed in the month, and it is fully paid with nothing cancelled, returned or refunded (worked out each time); the bonus is the highest step reached; one big-order extra per order from its books, sets opened into their books by Book Master category (all of Nalla Malayalam + the three Kuttivayana series = library, the three series, NM with a series, two series); the bonus is held while money is owed on an order older than `overdue_days`; streak = working days in a row (Sundays skipped); results final on the 5th. Routes in `src/routes/targets.js`: `GET /api/targets/me` (own race), `GET /api/targets/extra/:saleId`, `GET|PUT /api/targets/plan`, `GET /api/targets`, `PUT /api/targets/:user/:month` (Admin), `GET /api/targets/board` and `POST /api/targets/awards[/skip]` (Admin, Manager), `GET /api/targets/results[.xlsx]` (area `targets`: Manager Edit, Report Viewer View by default). Page `public/js/pages/targets.js` (Race, Targets, Month results, Bonus plan) and the cards on the Dashboard. Positions on the track are set through the DOM because the CSP allows no inline styles.

**Feature use (3 Dec 2026, ported from the Online school).** Table `feature_use` (day, role, device, kind, name, detail, n, secs, extra; no user column) and `feature_use_handled`, migration 0029. `public/js/usage.js` counts pages, active time, page open time, timed forms, errors, clicks, A → B → A and empty searches, and posts them to `POST /api/usage` about once a minute (and when the tab is hidden). Forms are timed through window events from `core.js` (`nm:drawer-open/close`, `nm:form-submit/saved/error`, `nm:api-error`) and, for forms outside a drawer, `nm:form-open` (payment, website upload, each stock count line). The sales Cancel form is now `cancel-form` so `c-form` means Edit customer only. `src/feature-use.js` holds the pages, the 12 timed forms and the suggestion rules; `GET /api/feature-use?days=` and `POST /api/feature-use/handled` need the `usage` area (Manager and Report Viewer View by default). Page: Manage → Feature use.

**Onsite visits: removed (30 Nov 2026).** The Visits page, Visits to make, Record a visit, the Visits area in Roles & access, the `/api/visits` and `/api/locations` endpoints and the visits on a customer's page are gone. The old visit rows stay in the `visits` table (kept in backups) and are not shown anywhere. Onsite sales are Exhibition sales only; older school and bookstore sales stay on their records. The location-type list left Settings with them.

**Customer filters and Google Contacts.** The Customers page can show repeat customers (2 or more orders) and customers who bought one book or set but not another; buying a combo counts as buying the sets inside it. "Download for Google Contacts" (Admin and Manager) saves the filtered list as a CSV to import at contacts.google.com, under the label *Nalla Malayalam Customers*. Each download is written to the audit trail.

**Old website orders.** `npm run import:website -- "/path/to/old_website_orders.xlsx"` (add `--dry-run` first) reads the WooCommerce order export. Run it *after* the order-sheet import: the team typed most website orders into the Google order sheet as well, so an order whose phone number already has an order from the day before to two weeks after is left out (the summary lists the ones whose amounts differ). The rest are saved as Online / Website sales with the website's order number, real lines and prices, Delivered and paid by card; a delivery charge stays inside the order amount. Stock is never changed, and running it again adds nothing twice.

**Sale form shapes (23 Nov 2026).** Record a sale offers Tele-sales and Exhibition (Online left on 30 Nov 2026: Website, Amazon and Flipkart orders come in by the monthly uploads only, and the server refuses a typed-in online sale; the Online role has no Record a sale button). A tele-sales order takes State (Kerala by default) and District (a list for Kerala, a text box elsewhere), has no due date, and can add a delivery charge and a COD charge by tick box; the amounts are on the Settings page, the COD charge is ticked when the payment method is COD, and both are stored on the sale (`delivery_charge`, `cod_charge`) inside its total. An Exhibition sale needs only the exhibition's name and the books: no address, no next visit date, handed over at once, saved under the Onsite channel with no visit row. On Customers, "Bulk order customers" lists anyone with one order of at least the copies or the amount set in Settings (10 copies or ₹3,000 at first), next to the repeat-customers, State and District filters.

**Customer list: two tabs (24 Nov 2026).** Customers shows only complete records. **Update needed** holds the rest, each with its reasons: *Name to check* (a remark or an address instead of a name), *Name in Malayalam*, *PIN missing*, *PIN wrong*, *Address missing*, *No order*. A record leaves the tab as soon as it is fixed; "Name is correct" clears a name flag. The tab also lists **Possible duplicates** (same name and PIN; the Admin merges them, keeping the record with more orders and the other number as a second number) and **Sales with no customer record**. A search looks in both tabs. Every customer carries an **Added from** label (Order sheet, Sales, WhatsApp group, Website, Calls, Visits) with a filter, and the orders filter offers once, twice, 3 or more, and 2 or more. The tele-sales form now has a PIN box. `npm run customers:tidy` (add `--apply` to save) cleans the imported records: WhatsApp notes, labels in names, phone numbers in addresses, district spellings and empty districts from the PIN, State from the PIN, and merges same-name-same-PIN records.

**WhatsApp sales group.** `npm run import:whatsapp -- "/path/to/WhatsApp Chat with ... .txt"` (add `--dry-run` first) reads an exported group chat. A post counts as an order when it has a phone number with a PIN code or an address; call lists and chatter are left out. Each phone number becomes a customer (source "WhatsApp group"); a number already in the app is not changed, except that an empty address, district, State or PIN is filled in. Each order post becomes a Tele-sales sale, Delivered and paid, with the book named in the post ("NML", "Story books", "KVS 1&2", "Part 2" and so on) at the price announced in the group at that date: the two-book pack ₹450 from 21 Mar 2025 and ₹490 from 16 Apr 2025, Part 1 ₹299, Part 2 ₹259, story books (Series 1) ₹320 from 27 Jun 2025 and ₹360 from 16 Nov 2025, Series 2 ₹350, Series 1 + 2 ₹690, pack + story books ₹800, COD ₹30 more (₹25 before July 2025). An amount written in the post is used as it is. A post with no book named counts as the two-book pack before 27 Jun 2025 and makes no sale after it. A post whose phone number already has an order in the app within ten days either side is taken to be that order. The same order posted again within three days is counted once. Stock is never touched, and running it again adds nothing twice. Run it after the order-sheet import.

**Website orders every month.** The **Online uploads** page (Website tab; called Website orders before 6 Dec 2026) (Admin, Manager, Online team) takes the order file downloaded from the website, as CSV or Excel. "Check file" shows what would happen and saves nothing; "Add the orders" saves. Duplicates are ignored: an order number uploaded before or already entered by hand, and an order whose phone number already has an order from the day before to two weeks after. Orders that are not Processing or Completed on the website are left out. The new website's file (columns Order, Customer, Email, Amount, Payment, Status, Date) is understood as well: an order counts when its payment is CAPTURED and it is not cancelled, failed or refunded. That file has no phone number, address or items, so its orders get no customer record (name and email are kept on the sale), and the book is taken from the amount when exactly one book or set has that website price; otherwise the order sits under "Other titles". Until someone uploads in the current month, the dashboard shows a reminder to these roles from the 1st; an upload with nothing new still marks the month as done. Uploaded orders are saved as Online / Website, paid by card and Delivered, and never change stock. `npm run import:website` runs the same import from the command line.

**Amazon orders every week (6 Dec 2026).** Online uploads → Amazon tab (`src/amazon-import.js`, `GET/POST /api/imports/amazon`, setting `amazon_upload`). It takes Seller Central's *All Orders* report (tab-separated .txt). `dry_run: true` returns the summary and one row per order without saving (no sale numbers are used up); the real call saves in one transaction. One sale per Amazon order (Online / Amazon, `platform_order_id` = Amazon order ID, `platform_status` = Amazon's status text, customer "Amazon buyer" with city, state and PIN, method Amazon, paid; salesperson an inactive "Amazon upload" user). Books: `SKU_MAP` (Amazon SKU → Book Master SKU), then ISBN (ASIN as ISBN-10 → ISBN-13), then the website importer's name matching, else Other titles. Status: Pending/Unshipped → Confirmed; Shipped (picked up, out for delivery) → Dispatched; Delivered to Buyer → Delivered; Returning to Seller → Dispatched; Returned to Seller → a `sale_returns` row with a `refunds` row (method Other, reference Amazon); Cancelled → left out, or cancels a still-open order. Stock: orders placed on or after `STOCK_FROM` (2026-12-01, the December count) have no `import_ref` and go through Stock reserved → Stock dispatched (dated the pickup day) like any order; earlier ones get `import_ref` `AMZ-<order id>` and do not touch stock. Returns received on or after `STOCK_FROM` put the books back either way. An order without enough free stock is kept as history and listed. Re-uploading moves existing orders forward only. The order drawer shows "We get ≈" = total − Σ qty × `book_costs.amazon_fee`. Menu count `webimport` adds 1 when the last Amazon upload is over 7 days old.

**ISBN (6 Dec 2026).** `books.isbn` (migration 0030), as typed; unique on its digits (`ux_books_isbn`), validated as 10 or 13 digits, searchable. Migration 0030 filled the ISBNs from the Nalla Malayalam book list by SKU, leaving any ISBN already set.

**Old daily dispatch form.** `npm run import:dispatch -- "/path/to/Daily Dispatch - Report Responses.xlsx"` (add `--dry-run` first) fills the **Dispatch report** page with the form's history: one figure per day and product, with the single books typed in the form's "Other" box recognised by name. A mistyped date is replaced by the day the form was filled in, two entries for one day are added together, and a test entry is left out. It replaces the imported history each time, so a newer export can be imported over the old one; a day typed in the app is left as typed.

**Daily dispatch report in the app.** On the Dispatch report page, **Add daily report** (Admin, Manager, Dispatch) opens the same form as the old Google Form: a date, a count for each set and book, and up to a few other items by name. Saving replaces that day's report, clearing every count removes it, and each change is kept in the history. The **Edit** button on a day opens it again. Stock is not changed by these reports. Orders moved to Dispatched in the app are counted by themselves, so use one way for a day, not both.

**Product list from the website.** `scripts/catalogue.js` follows nallamalayalam.in/books (story-book names and prices, Series 3 titles, the 12-book bundle). On a database that already has the products, run `npm run catalogue:update` to apply it.

**Prices and discounts (24 Nov 2026).** Everything sells at its MRP except the sets in a discount group, which sell at the MRP less a percentage for the channel. The groups and the starting rates (Settings → Discounts, Admin): Nalla Malayalam Part 1 + 2 — Website 18%, WhatsApp/tele-sales 15%, Amazon and Flipkart 10%; Kuttivayana two series (1+2, 2+3 or 1+3) — 15% / 10% / 10%; Kuttivayana all three series — 20% / 15% / 10%. Onsite and exhibition sales are at MRP. Which set is in which group is chosen in the Book Master (`books.discount_group`); prices are worked out when needed (`src/prices.js`) and rounded to whole rupees. A price typed on the sale always wins. Online orders can be Website, Amazon or Flipkart (Flipkart uses the Amazon rate). Migration 0014 sets every selling price to its MRP, drops the old per-book Website/Amazon prices, and puts the existing sets in their groups; `scripts/catalogue.js` adds the Kuttivayana 2 + 3 and 1 + 3 sets.

**Delivery and COD.** A tele-sales order adds a ₹40 delivery charge when the books come to ₹492 or less (free above that) and a ₹10 COD charge when the payment method is COD. All three amounts are in Settings; the delivery tick box can still be changed by hand on the sale.

**Theme.** The Admin picks the colours of the whole app in Settings → Theme (green, blue, teal, maroon, purple, orange, charcoal). The choice applies to everyone, the sign-in page included (read without signing in from `/api/theme`), and the logo takes the theme colour (the green logo PNG is used as a CSS mask). Each theme keeps text contrast at 4.5:1 or better.

**Customers: sort and "not bought since" (27 Nov 2026).** The customer list can be sorted (last purchase newest or oldest first, most orders, most spent, name, newest customers) and filtered to customers who have ordered before but not in the last 3, 6 or 12 months.

**Follow-up lists.** Each member shows **Bought before** (30 Nov 2026): the newest three books or sets they bought, with the month of the last order, and "+N more". With the filters set, **Save as a follow-up list** keeps the customers shown under a name, with a note for the team (`follow_up_lists`, `follow_up_members`). The members stay fixed. Each has a status: Not contacted yet, Contacted, No answer, Feedback requested, Feedback received, Review requested, Review posted, Ordered again, Not interested. The team sets it by hand; the app also moves people forward, never back: opening a WhatsApp message (feedback → Feedback requested, review → Review requested, any other → Contacted), logging a call (answered → Contacted, otherwise No answer), a feedback answer (Feedback received), and an order entered after the list was made (Ordered again, with the order). A closed list can be read but not changed until it is reopened. Lists use the Customers area of Roles & access.

**WhatsApp messages and feedback.** The WhatsApp button (a customer, the customers shown, a follow-up list) opens a drawer with the message choices in three groups (Ask: Feedback, Website review · Offer: Coupon, New book or set, Language Academy · Other: Share with friends, Own message), the text next to a preview of how it will look in WhatsApp, and, for several customers, **one by one**: the current customer with Skip and Open WhatsApp, a progress bar, and the next customer ready when the person comes back from WhatsApp. Anyone sent the same kind of message in the last 30 days is flagged (`POST /api/customers/recent-messages`). The wording, the website and review addresses, the coupon and the Academy text are set in Settings → General → Customer messages; `{name}`, `{link}`, `{review_link}`, `{website}`, `{coupon}`, `{product}`, `{price}`, `{academy_text}`, `{academy_link}` are filled in for each customer. WhatsApp opens with the text typed in and the person presses Send; each opened message is noted on the customer (`customer_messages`). A feedback request carries the customer's own link, `/f/<token>` (24 random characters; an unanswered link is reused for 30 days).

**The customer feedback page (28 Nov 2026).** The public page at `/f/<token>` needs no sign-in, shows only the first name, opens in Malayalam with an English switch, and has four looks, chosen in **Settings → General → Feedback page** (`settings` key `feedback_page`; `public/js/feedback.js`, `public/feedback.css`): **F · Your child's story** (the default: four steps — stars; what changed for the child and the child's age; what they like and why they bought; a sentence, with starters — while their review card fills in at the top), **A · Simple page** (everything on one screen), **C · WhatsApp-style chat** (questions as chat messages with tap-to-answer replies) and **E · Postcard** (they write a postcard to Nalla Malayalam; the stars are the stamp). C and F also ask what changed for the child (Reads on their own, Knows the letters, Asks for more stories, Speaks more Malayalam, Not started yet) and the child's age group (3–5, 6–8, 9–12, 12+). A customer who already answered keeps the look they answered in. An answer can be changed for 7 days. The thank-you offers a website review (send a screenshot for a coupon) and **Done**. Leaving without writing a website review — Done, or the phone's Back button — asks, for 4 or 5 stars with a comment, **"may we show this on our website?"**, in the page's own look (a bottom sheet, a chat message, "pin it on the readers' wall", or their card as it will look on the website). Reopening the link asks again if it was never answered. The answer can be changed from the link at any time, even after the 7 days. Low ratings are thanked without the website question.

**Customers → Feedback.** Answer cards, newest first: stars, the customer and their place, when, which page look, the comment, and what they picked (including the answers about the child). Four figures at the top: answers and the share of links answered, average rating (last 90 days), OK to show on the website, and 3 stars or less with how many have not been called back (a call logged to the customer after they answered counts). Filters: with a comment, 5 ★, 4 ★, 3 ★ or less, Call back, OK for website. A rating of 3 stars or less is marked **Call back** with a Log a call button until someone calls. The bar charts (stars, likes, reasons, what changed, ages) are behind a link.

**Website reviews (Customers → Website reviews, 28 Nov 2026).** Reviews customers agreed to show on nallamalayalam.in, kept apart from the answers in `website_reviews` (migration 0021; `src/routes/reviews.js`, `public/js/pages/reviews.js`). A review comes in when a customer says yes on their link — with their first name, district (or State), the child's age group if given, their stars and words, the language (Malayalam, English or both) and the book from their latest order — or when someone adds one with **+ Add a review** for praise that came on WhatsApp, a call, Google or Instagram; that needs "The customer agreed" ticked and a note of how they agreed. Every review waits for the Admin or a Manager: **Waiting for approval** opens as a queue, one review at a time, with Approve and next, Hide, Skip and Edit text (keys A, H, →) and a preview of how it looks on the website; **Approved** and **Hidden** are a table with filters (where from, book, search) where several can be ticked and approved, hidden or put back to waiting together. Edit text fixes spelling or shortens; the customer's own words are kept (`original_text`). If the customer changes their words, the review goes back to waiting with the new words; if they say no, or change to 3 stars or less, it is taken off (`withdrawn`). **Download approved (Excel)** gives name, place, about ("Parent of a 6–8 year old"), stars, review, book, language, date and where it came from, to add to the website by hand. Answers given before this change are never used. Access: the Customers area; approving, hiding and the download are for the Admin and a Manager; others see the approved reviews and the ones they added, without the customer's details. Every change is in the audit log.

**Labels, bills and order messages (27 Nov 2026).** Any sale has **Print bill** (an A4 bill with the books, charges, paid and balance, and the UPI ID while money is due). Orders that go by post have **Print label**, and Sales has **Print labels** for the orders shown: two labels per A4 page in the website's layout (to address, PIN and phone; PREPAID or "COD · collect ₹…"; courier and tracking number as a Code 128 barcode, or a blank box when there is none yet; logo; India Post booking office, biller name, SPCOD biller ID and contract ID; order number with its barcode; books; gift pack; return address). The page is `/print.html` (`public/js/print.js`, `barcode.js`, `print.css`) and uses the signed-in session. Dispatch types or scans the courier and tracking number on the sale before printing, or when marking it Dispatched (`sales.courier`, `sales.tracking_no`); the sale form has a **Gift pack** tick box (`sales.gift_pack`). After a tele-sales or online sale is saved, the sale offers **Send order confirmation** on WhatsApp (books, charges, total, and how to pay: UPI ID, cash on delivery, or paid in full); marking Dispatched can open WhatsApp with the **Dispatched** message (courier, tracking number, tracking page). The label details, couriers (name | tracking page) and the wording of both messages are in Settings → General.

**Next book.** Customers → Next book counts, for each step in Settings (first book → next book; by default NM Part 1 → Part 2, NM set → Kuttivayana Series 1, KVS 1 → 2, KVS 2 → 3, KVS Bundle 1 → Series 3), the customers who own the first but not the next and have bought nothing for the waiting time (1 month by default). "See them" opens Customers with that filter (`ready_for`); "Make a follow-up list" saves them as a list. Customers already in an open list made for the same step are left out.

**Assigning follow-up lists (27 Nov 2026).** The Admin or a Manager assigns a list to one or more people (active Tele-sales, Online, Onsite and Manager logins): **Assign** on the list, or **Assign / Change** in the "Assigned to" column of Follow-up lists (`follow_up_assignees`, migration 0020; `PUT /api/followups/:id/assignees`, logged). The people assigned see it under **Assigned to you** at the top of Follow-up lists and can change statuses, WhatsApp and log calls; only the Admin, a Manager or whoever made the list can assign, close or reopen it. A Tele-sales person on Own only works an assigned list without its customers joining their Customers list: names they do not own are shown without a link to the customer page, WhatsApp from the list works for every customer in it, and a logged call makes that customer theirs as usual.

**Insights (Tele-sales → Insights).** One page on where customers are, when they buy and answer the phone, and how they buy, for the tele-sales team (`/api/insights`, `public/js/pages/insights.js`). Four advice cards (best time to call, when to call back, busy season, where to call first); a Kerala district map (tiles, coloured by customers, orders, sales, repeat rate or customers with nothing in 6 months) with a table per district (customers, orders, repeat rate, average order, top book, COD share, nothing in 6 months, and **Make a list**, which saves those quiet customers as a follow-up list); calls answered by day and time (shown once 200 calls are logged in the period, as call times are the only times of day the app has); orders by month and weekday; time from first to second order; and buying patterns (first book, what the second order holds, payment methods, multi-copy orders, calls that end in a sale). Filters: period, channel, book. Access: the Insights area of Roles & access (Admin, Manager, Tele-sales and Report Viewer by default).

**Duplicate warning, own edits (3 Dec 2026).** `POST /api/sales` refuses a sale with the same contact number and the same books and quantities as a sale from the last 3 days that is not cancelled (409, `code: 'POSSIBLE_DUPLICATE'`, with `duplicates`), unless the body has `confirm_duplicate: true` (the form's **Save anyway**). Exhibition sales are not checked. `GET /api/sales?payment_status=duplicates` lists sales that have such a twin within 3 days. `PATCH /api/sales/:id` is open to the sale's own sales person or the person who saved it (Sales edit) while the order is Confirmed, Packing or Ready to Dispatch, without changing its date or sales person; the Admin can change any sale at any time. Cancel (`POST /api/sales/:id/cancel`) is the delete, with quick reasons in the form.

**To pack and COD to collect (Dispatch, 3 Dec 2026).** `src/routes/dispatch-work.js`, `public/js/pages/dispatch-work.js`, Dispatch area of Roles & access (Admin, Manager, Dispatch edit). `GET /api/to-pack[?status=]` lists Confirmed, Packing and Ready to Dispatch orders (not onsite, not imported) with address, District, State, PIN, books and the COD amount, plus counts per status. `GET /api/cod-to-collect` lists COD orders that are Dispatched or Delivered with a balance, with the day their stock was dispatched and days waiting (late after 4 days, `COD_DAYS`). `POST /api/cod-to-collect/paid` `{ ids, paid_on, method, note }` records a payment of each order's full balance in one transaction, with history; orders no longer owing are skipped. `GET /api/dispatch-report/orders?date=` lists the orders whose stock was dispatched that day (the Dispatch report's day links).

**Delivery check (Dispatch → Delivery check, 27 Nov 2026).** A daily call list for the dispatch team (`/api/delivery-checks`, `src/routes/delivery.js`, `public/js/pages/delivery.js`). It holds our own parcels only (Tele-sales, WhatsApp and Website orders sent by India Post or DTDC; not Amazon or Flipkart, not onsite sales) from 4 days after their stock was dispatched (Settings → General → Delivery check: 2 to 14 days). Orders brought in from the old sheets never appear. Each call is saved in `delivery_checks` (migration 0019) with one of six results: Delivered, happy (the order moves to Delivered); Delivered, not happy; Not delivered yet (back on the list 2 days later); No answer (back the next day; after 3 in a row it goes to Couldn't reach); Wrong or switched-off number (Couldn't reach); Returned to us. Not happy, not delivered and returned need a note and wait under **Needs action** until someone marks them sorted with what was done (a later "delivered" call sorts a "not delivered" by itself). Tabs: To call, Needs action, Couldn't reach, Checked (by month, with the share of happy customers). The calls also show on the order and on the customer page. The menu now has a **Dispatch** group with Delivery check and Dispatch report. Access: the Delivery check area of Roles & access (Admin, Manager and Dispatch record calls; Report Viewer reads).

**Book Master from the website (27 Nov 2026).** Book Master shows two lists, **Books** and **Bundles**; each entry carries its Malayalam title, author (where the website gives one), website page and an Amazon link field. SKUs are the website's (`NMP1OCT2026`, `KVS1BUNDLEOCT2026`, `KVS123BUNDLENOV2026` …), so the website order import matches them directly. Migration 0018 renames the old SKUs, fills in the Malayalam titles, authors and website links, updates the next-book suggestions and saved follow-up lists to the new SKUs, and adds the Kuttivayana Series 2 & 3 (`KVS23BUNDLENOV2026`) and Series 1 & 3 (`KVS-13`, not on the website) bundles if the database does not have them. "Pinne njaanengane poo tharendoo" is not in the app. Search in Book Master also matches Malayalam titles and authors.

**Prices & links (Sales → Prices & links).** One page for the tele team (`/api/pricelist`, `public/js/pages/pricelist.js`): links to share (website, books page, Amazon, YouTube, Instagram, Facebook — each with Copy and WhatsApp), offers and coupons with what they give, who they are for, where they work and until when (Running / Upcoming; the Admin also sees Ended and Stopped), and every book and bundle with its MRP and price on the website, WhatsApp/phone, Amazon/Flipkart and onsite, with a link to its website page. The Admin adds and edits coupons (`coupons` table; codes are upper case, unique) and the links (Settings key `links`). Empty links are hidden. The coupon itself still has to be set up on the website: this page only tells the team about it.

**Costs & profit.** Hidden from the menu for now (24 Nov 2026); the page still opens at `#/profit`. Admin and Manager have a Costs & profit page. Each book or set has its costs per copy (printing, packing, postal, misc, ad cost, Amazon fee, royalty %, commission %); the page shows profit and margin per copy for tele-sales, Website, Amazon and onsite, the break-even price, and an estimate of profit on what was sold in a period. "Try a price" in the cost form shows what a school or bookstall rate leaves. The starting figures come from the costing sheet (`scripts/catalogue.js`, `COSTS`) and are only filled in where a product has none.

**Admin corrections and settings.** The Admin can: change a saved sale (details and books; stock and totals are corrected with it), change or remove a payment, change or remove a call, edit the dropdown lists (Settings: payment methods, call statuses and outcomes, customer types) and choose which costs count for each channel (Costs & profit). Every correction asks for a reason and is kept in the history. A few list choices the app's rules depend on (COD, Answered, Follow-up, Sale, School, Bookstore, Exhibition, the four base customer types) cannot be removed.

**Dashboard charts.** Admin and Manager see sales charts under the dashboard figures: sales by day, week or month, and by product, sales person, district, channel and payment. Filters: period, channel, sales person, book. Each bar opens the orders behind it. The charts are plain SVG drawn by `public/js/charts.js`; the data comes from `GET /api/dashboard/trends`.

**WhatsApp, one at a time.** The Customers page and each customer profile have a WhatsApp button. It opens WhatsApp with a message typed in (optionally about a chosen book); the person presses Send. The app itself sends nothing.

## 8. Tests

`npm test` runs 68 API acceptance tests in two files side by side, each with its own fresh database (about 5 minutes): `test/acceptance.test.js` (34 tests: Phase 1 and the first additions; `npm run test:core`) and `test/features.test.js` (34 tests: roles & access and the features since; `npm run test:features`). Shared set-up is in `test/helpers.js`. Part 1 still builds the online and school/bookstore sales of its story the way the app took them before 30 Nov 2026, through `allowOld(true)` in `src/routes/sales-create.js` (a switch for those tests only); part 2 checks that the app refuses them now. They cover: rejected unauthenticated/cross-site requests · user management per role · Book Master and its audit trail · manual stock movements and the no-negative-stock rule · tele-sales, online and onsite sales · customer matching by contact number · per-role visibility · multiple payments · dispatch deducting once under simultaneous clicks · cancellation releasing stock · returns · stock equal to its movement history · no overselling under simultaneous orders · dashboard figures matching the records.

Note on the local database: the built-in development Postgres is a single shared session, so the app gives it one connection and requests take turns. Supabase uses a normal connection pool; stock changes are single guarded statements backed by database CHECK constraints, so they are safe there too.
