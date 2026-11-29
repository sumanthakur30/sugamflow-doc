# SugamFlow database optimization (Round 1)

Date: 29 Nov 2026. Plans were run with `EXPLAIN (ANALYZE, BUFFERS)` against local Postgres 17 on `localhost:5432`. No index was created. No production RDS plan was captured.

Local volumes: `productdb` 30,753 products (three shops near 10,000), `orderdb` 699 orders and 1,140 lines, `stockdb` 569 stock rows and 140 batches, `userdb` 548 users. `flyway_schema_history` is absent in `productdb` and `orderdb`, so this database is not a clean record of the migration files. Indexes below are split into “present here” and “present only in source”.

## Plans that were actually run

### Product page, sort by name, limit 25

Shop `TRUST-PHAR-01`, tenant 100, 10,025 products. Index `idx_products_tenant_shop_id` is used. The bitmap heap scan still returns all 10,025 rows, then a top-N heapsort keeps 25.

- Execution: 18.5 ms
- Buffers: 250 reads
- Planner expected 3,341 rows and got 10,025, so statistics are stale, but the shape would be the same with perfect stats: `ORDER BY name` is not in the shop index, so the shop’s rows are read

This matches `getProductsPage` when there is no catalog context. It does not match `pageMatchingCatalog`, which issues up to 50 of these page queries (100 rows each) and merges them in Java.

### Product search `lower(coalesce(name,'')) LIKE '%pantop%'`

This is the expression in `ProductSearchSpecifications.likeIgnoreCase`. Same shop.

- Uses `idx_products_tenant_shop_id` only
- Filter removes 10,022 of 10,025 rows
- Execution: 8.0 ms
- Does not use `idx_products_name_trgm`

### Product search `lower(name) LIKE '%pantop%'`

Same shop, expression that matches the index definition.

- Bitmap index scan on `idx_products_name_trgm`, 20 rows
- Filter then keeps the 3 rows for this shop
- Execution: 8.2 ms
- One planning time was 541 ms on a cold planner. That number is not a steady-state figure. The execution shape is the one that matters

The trigram index works. The repository predicate does not match it, because `coalesce` and, on other fields, `trim` change the expression. Eight milliseconds versus eight milliseconds on 10,000 rows is not a user-visible win by itself. The win appears when the shop is larger, when the search also joins medicine details, and when 25 of these run together.

### Order list, `ORDER BY id DESC LIMIT 25`

Shop `TRUST-POLY-01`, tenant 100, 162 orders. `deleted_at` exists.

- Bitmap index scan on `ix_orders_tenant_shop_order_date` (shop + `order_date`, not `id`)
- Heap reads all 162 shop rows, filters `deleted_at IS NULL`, top-N sorts by `id`
- Execution: 26.0 ms

The date index is the right index for the dashboard query that sorts by `order_date`. The list screen sorts by `id`. At 162 rows the extra sort is cheap. There is no local index on `(tenant_id, shop_id, id DESC) WHERE deleted_at IS NULL`.

### Customer history

`customer_id = 9001` for that shop, 25 matching orders.

- Same shop index, then a filter. 137 rows removed
- Execution: 1.0 ms
- No index contains `customer_id`. Source migrations also have no `customer_id` index

This is the query `getOrdersByUserId` uses. The bill screen does not call it. The bill screen downloads every order page instead. Fix the API used by the bill before adding this index. The index is still the right support once the API filters by customer.

### Order lines for those 25 orders

`order_items` on this database has only `order_items_pkey`.

- Seq scan of all 1,140 lines, hash semi-join to 25 order ids
- Execution: 0.5 ms

`idx_order_items_order_id` is in `order-service` migration V33 and is not on this database. The seq scan is cheap at 1,140 rows and linear in the whole table, not in the shop. Confirm RDS before treating V33 as already applied.

### Stock

`stock` on this database has only `stock_pkey`. Largest shop has 119 rows. A name `LIKE` would be a seq scan. Source migrations define `ux_stock_tenant_shop_product` and FEFO batch indexes. They are not here. No stock `EXPLAIN` was captured beyond the index list, because 569 rows will not show a meaningful plan difference.

## Query patterns that cause the plans

| Path | Code | What the database sees |
|---|---|---|
| `GET /products` | `ProductService.getAllProducts` loads the shop, then caps in memory (default 500) | Full shop read. Controller marks the route deprecated |
| `GET /products/page` with catalog context and no search | `pageMatchingCatalog` | Up to 50 pages of 100, filtered in Java. Total can be short of the real count (`TRUST-PHAR-01` is 10,025) |
| `GET /products/page` search | `ProductSearchSpecifications` `lower(coalesce(...))` across code, name, category, barcode, HSN, auto-part, and medicine columns, `LIKE '%token%'` | Shop bitmap plus filter. Trigram indexes exist for `lower(column)` without `coalesce` |
| Ranked search | fetches at most 100 rows, sorts in memory, reports `total` as that window | Later pages are slices of those 100, not of the table |
| `GET /orders` | page by `id DESC`, then `findAllByIdInWithItems` | Shop rows plus lines. Lines are in the JSON (`OrderMapper.toDTO`) |
| `GET /stock` | `getAllStocks` loads the shop, then slices | Full shop stock. Page API exists and the list screen uses it |
| Customer page | `LOWER(...) LIKE '%term%'` plus `role NOT IN :excludedRoles` | Trigram indexes in user-service V9 are partial on a constant role predicate. A bound `NOT IN` will not use a partial index. Phone-digit search wraps `phone` in `REPLACE`, which will not use the phone trigram |
| Login | `LOWER(TRIM(shop_id))` and `LOWER(TRIM(username))` | Unique `username` is case-sensitive and has no `shop_id`. Table is small relative to products |

`Product.medicineDetail` and `autoPartDetail` are `@OneToOne` with no fetch type, so they are eager, and they are not `@JsonIgnore`. List queries do not `JOIN FETCH` them. `open-in-view=false` everywhere checked. The page response is still the entity, so those details are serialized when present. `getProductById` does `JOIN FETCH`. The list path does not.

`SELECT *` without `LIMIT` exists on cheque collection queries in payment-service. That service was not in the timed set. `OrderItemRepository.sumVelocityByProduct` filters `UPPER(status)` and groups by `product_id`. No local index supports `product_id` on `order_items`.

No `hibernate.jdbc.batch_size` or `default_fetch_size` is set in the six retail services. Hikari on the running local product container is max 2, min idle 0, connection timeout 30s. Compose file default for a full stack is max 4. EC2 compose default is max 3.

## Index recommendations

Only where a measured plan or a cited query has no matching index. Validate on the target database with `pg_indexes` and `EXPLAIN` before creating anything. Several of these already exist as migrations and are simply not on this laptop.

| Proposal | Why | Do not apply blindly because |
|---|---|---|
| Make catalog paging a SQL `WHERE` on product type, with `(tenant_id, shop_id, name)` or the real sort column | The measured plan reads 10,025 rows to return 25, and `pageMatchingCatalog` repeats that up to 50 times | An index does not fix the Java loop. Change the query first, then index the new `WHERE` |
| Change search to `lower(name) LIKE` (and the same for the medicine columns that already have trigram indexes), and keep `coalesce` only if the column is nullable and the index expression is updated to match | Measured: `coalesce` disables `idx_products_name_trgm` | Rewriting every searched column’s index is wasted if the UI search is only name and generic. Match the columns the picker actually sends |
| `(tenant_id, shop_id, id DESC) WHERE deleted_at IS NULL` on `orders` | List sorts by `id` and always filters `deleted_at`. Current index is `order_date` | At 162 rows the plan is 26 ms. Worth it when a shop has tens of thousands of bills, not before |
| `(tenant_id, shop_id, customer_id, id DESC) WHERE deleted_at IS NULL` | Customer history filters `customer_id` after reading the shop | Only after the bill screen calls a customer-scoped API. Today it downloads all pages |
| `order_items(order_id)` | Measured seq scan of the whole line table. Migration V33 already states this index | Check RDS. If V33 is applied there, do nothing |
| `stock (tenant_id, shop_id, product_id)` unique | Lookup and reservation use those columns. Migration exists. This database has only `stock_pkey` | Check RDS before adding a second unique index |
| Do not add a trigram index on `stock.product_name` yet | The list screen searches it with `LOWER(COALESCE(product_name))`, and this table has 569 rows | Revisit when a shop holds tens of thousands of stock rows and the search is still a seq scan |

`ANALYZE` on `products` would correct the 3,341-versus-10,025 estimate. That does not remove the 10,025-row read.

## What not to do

- Do not add indexes for every `LIKE` column in `ProductSearchSpecifications`. The statement searches many columns with leading wildcards. A trigram index per column is justified only for the columns the typeahead uses.
- Do not turn on Redis to hide the 10,025-row read. The cached page would still be built from that read, and the catalog walk’s total would stay wrong for 10 minutes.
- Do not run `CREATE INDEX` on production during shop hours without `CONCURRENTLY` and a check that the index is not already there.
