# SugamFlow optimization roadmap (Round 1)

Date: 29 Nov 2026. Nothing in this list is implemented. Round 2 starts only after this roadmap is approved, and each change needs a before-and-after number from the test plan.

Do not start Round 2 by enabling Redis or by adding infrastructure.

## Checkpoint status

| Checkpoint | Status |
|---|---|
| 1. Baseline API times | Partial. Sequential medians on this laptop for login, product page, orders, stock, effective-config. See the performance audit. Not a load percentile. No Lighthouse |
| 2. Database plans | Partial. Local `EXPLAIN ANALYZE` for product page, both search shapes, order list, customer filter, order lines. Not RDS. Local indexes do not match the migration files |
| 3. Cache hit ratio, TTL, invalidation | Measured empty Redis (0 hits, 0 misses, 0 keys). Customer map has no metric, no TTL, and missed eviction. Product Redis flag is false |
| 4. Load test | Not run. k6 scripts exist under `load-tests/k6`. Do not point them at production |
| 5. Before/after proof | Not applicable until a change is made |

## Critical — do these first

### C1. Stop the catalog walk and the parallel re-download

- Where: `ProductService.pageMatchingCatalog` in product-service. `getAllProductsForBilling` / `fetchAllProductPages` in `shop-management-ui/src/app/services/product.service.ts`. Login sync in `MasterDataSyncService`. Order form `bootstrapCatalogData`.
- Now: a catalog page loads up to 5,000 products in Java. The UI requests up to 25 such pages in parallel on login and again on Add Order. `TRUST-PHAR-01` has 10,025 products, so the walk also reports a short total.
- Change: filter catalog type in SQL and return a normal page. Billing search already has a 200 ms typeahead (`ProductSearchPickerComponent`). Use that path. Keep Dexie for offline only, and sync it in the background with a single cursor, not 25 parallel full walks.
- Complexity: medium. Risk: pharmacy and lab screens that depend on “all products are local” for price and FEFO. Validate those screens one shop type at a time.
- Proof: one `GET /products/page` for `TRUST-PHAR-01` returns 25 rows and a total of 10,025, with a plan that does not heap-fetch 10,025 rows. Login no longer fires 25 product calls. Record median and query count.

### C2. Repair customer cache invalidation before any other cache work

- Where: `UserService` cache annotations versus `CustomerController` multi-argument create, update, and delete. `user-service` `CacheConfig` fallback map.
- Now: the live cache is an unbounded `ConcurrentMap`. Controller saves do not evict. A hit skips the permission check inside the method.
- Change: evict from the methods the controller calls, and include the smallest TTL or a max size. Add the caller capability to the key, or authorize in the controller and keep the cached method free of security decisions.
- Complexity: low. Risk: extra database reads on customer search if the cache is bypassed. That is the safe direction.
- Proof: create a customer, immediately `GET` the same page, and see the new row. Repeat after a process restart is not the test. The test is one process, before and after save.

## High

### H1. Customer-scoped order history on the bill

- Where: `order.service.ts` `getOrders()` (walks up to 50 pages of 200). `order-form.component.ts` calls it on customer select and again in edit.
- Now: the browser downloads the shop’s orders, including lines, to show one customer.
- Change: call an existing customer filter if one exists, or add `customerId` to the paged order API and use it. Cap the history (for example the latest 50). Do not add a `customer_id` index until that query is the one in production and `EXPLAIN` shows a shop-wide filter.
- Complexity: medium. Risk: bill screens that showed cross-customer data on purpose. Confirm with the current history panel.
- Proof: selecting a customer on `TRUST-POLY-01` issues one request, not one per 200 orders. Payload well under the 42 KB-per-25-orders shape times the whole shop.

### H2. Order list payload

- Where: `OrderRepository.findAllByIdInWithItems` and `OrderMapper.toDTO`.
- Now: 25 orders on `GEN-DEMO-01` were 42 KB because lines are in the list.
- Change: list DTO without lines. Detail and print keep the full order.
- Complexity: low to medium. Risk: any list column that reads a line field. Check the orders grid before dropping lines.
- Proof: list body size and time, same shop, before and after. Detail `GET /orders/{id}` still returns lines.

### H3. Stock search debounce, and no unpaged stock on the product grid

- Where: `stock-list.component.ts` `onFilterChange`. Product list `forkJoin` of unpaged `getStocks()` and, for medicine, all batches.
- Now: every keystroke hits `GET /stock/page`, and responses can arrive out of order. Product list pulls every stock row for a 25-row grid (15 s component cache, not shop-keyed).
- Change: debounce and `switchMap`, same as the product list (about 280 ms). Load stock for the product ids on the page.
- Complexity: low. Risk: low-stock filter that needs a wider set. That filter already has its own path (up to 5 pages of 200). Leave it, and measure it separately.
- Proof: typing a 5-character search produces one request, and the last response wins.

### H4. Hashed asset cache headers

- Where: `scripts/sugamflow-ui-www.conf`.
- Now: only robots, sitemap, and llms are cached. JS and CSS are hashed (`outputHashing: all`) and uncached.
- Change: immutable cache for hashed files, `no-cache` for `index.html`. No change to `/api/`.
- Complexity: low. Risk: a bad `index.html` cache would stick users on an old app. Do not cache `index.html` for long.
- Proof: response headers on a hashed bundle and on `index.html`. This does not need a database plan.

## Medium — after the critical paths are re-measured

### M1. Align search SQL with the trigram indexes

- Where: `ProductSearchSpecifications.likeIgnoreCase`.
- Evidence: `lower(coalesce(name,''))` scanned 10,025 rows; `lower(name)` used `idx_products_name_trgm`.
- Change the predicate, or change the index expression, for the columns the typeahead actually queries. Then `EXPLAIN` again.
- Do not add a new trigram index per column as the first step.

### M2. Confirm indexes on RDS, then apply only the missing ones

Local gaps that source migrations already describe: `order_items(order_id)`, stock `(tenant_id, shop_id, product_id)`, product barcode `(tenant_id, shop_id, lower(barcode))`, orders `(tenant_id, shop_id, deleted_at)`. A new `customer_id` index waits on H1. Run `pg_indexes` on RDS first. This laptop has no `flyway_schema_history` in those databases, so it is the wrong source of truth for production.

### M3. Effective-config and dashboard fan-out

Effective-config warm median was 127 ms and is refetched on shop change with no server cache. The owner dashboard fires 10 widget calls. Cache the config for 30–60 s per shop, and only after C2’s eviction rules are the pattern. Dashboard caching waits until the widgets are known to be read-only aggregates.

### M4. In-flight and medicine-search keys

Add shop id to the medicine-search memory key. Include a shop discriminator in the in-flight GET key if two shops can share a URL in one tab.

### M5. Gateway and pool honesty

Document the real EC2 pool and heap after a read-only check of the host env (no secret values in the doc). Do not raise Tomcat threads. Do not raise Hikari until RDS `max_connections` is known. Shorten the gateway 120s timeout only for routes whose own work is a normal read. Leave export and import on a longer limit.

## Low

- Clear the product-export `setInterval` on destroy.
- Unsubscribe the order-list `queryParamMap` and login `queryParamMap` handlers.
- Lazy-load ZXing so the login chunk does not include the camera scanner.
- Rebuild `BCryptPasswordEncoder` once, not per login. Warm login is already about 130 ms, so this is not the first move.

## Explicitly not in this roadmap

- Enabling `APP_CACHE_REDIS_ENABLED` on product, user, or account.
- A new Redis, Kafka, or second cache framework.
- Write-behind caching of bills or stock.
- A second EC2 or a second RDS.
- Rewriting the UI framework or introducing a new data-grid library.

## Suggested Round 2 order

1. C2 customer eviction (small, correctness, easy to prove).
2. C1 catalog SQL page and removal of the 25-page download (the user-visible win on a real pharmacy).
3. H1 and H2 on orders.
4. H3 stock search.
5. H4 nginx headers.
6. Re-run the test plan. Only then consider M1 and a shop-scoped product cache.

Each step ships alone, with the previous step still working: open a bill, save a customer, search a product, print an invoice.
