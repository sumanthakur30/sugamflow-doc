# SugamFlow performance audit (Round 1)

Date: 29 Nov 2026. Scope: retail platform that is open in this workspace — Angular `shop-management-ui`, gateway, auth, shop, product, stock, order, user, account. School, hospital, and CRM are shared only where the same gateway, Postgres, or Redis is involved.

This round is an assessment. No application code, cache flag, or schema was changed.

## How a request moves

```mermaid
flowchart LR
  browser[Angular shop UI]
  nginx[Nginx SPA plus proxy]
  gateway[gateway-service :9090]
  svc[Shop product stock order user auth]
  pg[PostgreSQL per service database]
  redis[Redis]
  browser --> nginx --> gateway --> svc --> pg
  svc -.-> redis
```

Local `ng serve` skips Nginx and proxies `/api` to `127.0.0.1:9090` (`shop-management-ui/proxy.conf.js`). Production Nginx (`scripts/sugamflow-ui-www.conf`) serves the hashed Angular build from `/var/www/sugamflow-ui` and proxies `/api/` to `localhost:9090`. The gateway checks the JWT locally and copies tenant and shop claims downstream. It does not call auth-service on each request.

Postgres is one database per service on the laptop (`productdb`, `orderdb`, `stockdb`, `userdb`, `shopdb`, `authdb`). Production compose points those URLs at RDS. Redis is running, but the product container measured today has `APP_CACHE_REDIS_ENABLED=false` and excludes Redis auto-configuration. Redis `DBSIZE` was 0.

## What was measured, and what was not

Measured on this laptop after SEQ 00, sequential calls only. Not a load test. Not production. Not Core Web Vitals.

Warm times are the median of a handful of calls. The first call after startup is called out separately because it dominates the average.

| Call | n | Body | Warm median | Cold max |
|---|---|---|---|---|
| Gateway `/actuator/health` | 20 | 49 B | 24 ms | 808 ms |
| Shop health | 15 | 49 B | 38 ms | 1.7 s |
| Auth health | 15 | 49 B | 42 ms | 3.0 s |
| Public shop `GEN-DEMO-01` via gateway | 15 | 726 B | 57 ms | 1.6 s |
| `POST /api/v1/auth/login` as `demo` / `SHOP_OWNER` | 8 | token only, not stored | 127 ms | 9.4 s |
| `GET /api/v1/products/page?size=25` | 8 | 6.0 KB | 57 ms | 2.0 s |
| Same with `search=para` | 5 | 102 B | 46 ms | 109 ms |
| `GET /api/v1/orders?size=25` | 5 | 42 KB | 110 ms | 8.5 s |
| `GET /api/v1/stock/page?size=25` | 5 | 5.2 KB | 161 ms | 870 ms |
| Shop effective-config | 5 | 4.0 KB | 127 ms | 6.2 s |
| `GET /api/v1/stock` unpaged | 2 | 5.1 KB | 39 ms | 43 ms |

`GEN-DEMO-01` is a small shop (44 orders). The product search body of 102 bytes is an empty or near-empty page, so it does not represent a heavy search. The order list is the outlier on payload: 25 orders, about 42 KB, because each order includes its lines.

Database plans below were taken with `EXPLAIN (ANALYZE, BUFFERS)` on this same Postgres. Largest local catalogs: `TRUST-PHAR-01` 10,025 products, `MED-HEALTH-01` 10,009, `MED-DEMO-01` 10,008. Largest order shop: `TRUST-POLY-01` 162 orders, 1,140 order lines in the whole database, 569 stock rows, 548 users.

Not measured: Lighthouse, LCP, INP, CLS, production RDS plans, Redis hit ratio under real traffic (there is no traffic in Redis), k6, or a browser pass of billing. Those are in the test plan. Do not treat the medians above as production p95.

## What is already in good shape

- Product, order, and stock list screens ask for 25 rows. Product desktop and order mobile use a virtual scroll viewport for that page.
- Many hot screens use `OnPush` (product list, order list, order form, stock list).
- Identical GETs already in flight share one response (`in-flight-request.interceptor.ts`). Completed responses are not kept.
- Product page size is capped at 100 in `ProductService.getProductsPage`. Order list size is capped at 200. Customer page size is capped at 200.
- Order list uses one page query plus one `JOIN FETCH` of lines for those ids, not a query per order.
- Gateway JWT verification is local. Login shop-status calls have a 5s connect timeout, 10s response timeout, and a 2-minute in-process map (`ShopLoginGuard`).
- Product Redis cache, when enabled, logs a cache error and serves from the database instead of returning HTTP 500 (`CacheConfig.errorHandler`).
- Trigram indexes exist for `lower(name)` and medicine fields, and a plan that uses `lower(name) LIKE '%pantop%'` does use `idx_products_name_trgm`.

## Findings

### Critical — pharmacy catalog walks thousands of rows, then the UI repeats it

`ProductService.pageMatchingCatalog` (`product-service`, around lines 366–404) is used whenever a catalog context is set and there is no search text. It loads up to 50 database pages of 100 products (5,000 rows) into a Java list, filters the catalog in memory, then slices the requested page. The reported total is the scanned window, not the true table count. `TRUST-PHAR-01` has 10,025 products, so one such request never sees the second half of the catalog.

Even the plain page path, with no catalog context, does not stop at 25 rows when sorting by name. Plan for tenant 100, shop `TRUST-PHAR-01`:

- Index `idx_products_tenant_shop_id` finds the shop.
- The heap scan returns all 10,025 rows.
- A top-N sort keeps 25.
- Execution 18.5 ms, 250 buffer reads.

Eighteen milliseconds is acceptable once. It is not acceptable multiplied. The UI does that:

- Login calls `MasterDataSyncService`, which calls `getAllProductsForBilling(200, 25)` (`product.service.ts` 246–338). The server caps size at 100, and the client then requests up to 25 pages in parallel.
- Add Order calls the same download again, plus unpaged `GET /api/v1/stock` and, for medicine shops, every inventory batch (`order-form.component.ts` bootstrap).
- If those calls carry a pharmacy catalog context, each of the parallel page calls runs `pageMatchingCatalog` and repeats the 5,000-row walk.

Local pool on the running product container is `SPRING_DATASOURCE_HIKARI_MAXIMUM_POOL_SIZE=2`. Production compose default is 3, and the gitignored env example used on the EC2 notes is 5. Twenty-five parallel catalog walks against a pool of 2–5 will queue behind each other and behind billing.

Customer impact: opening the shop and opening a bill on a 10,000-SKU pharmacy. The small `GEN-DEMO-01` timing (median 57 ms, 6 KB) does not show this.

### Critical — customer cache can go stale, and a hit skips the permission check

`user-service` enables caching (`UserServiceApplication`). With Redis off, `CacheConfig.fallbackCacheManager` is a `ConcurrentMapCacheManager` for `customers-page` and `customers-cursor`. It has no TTL and no size limit.

`getCustomerUsersPage` is `@Cacheable`. The key is tenant, shop, page, size, search, and sort. It does not include the caller. `requirePermission("MANAGE_CUSTOMERS")` is inside the method, so a hit never runs it.

Eviction is on `createUser(User)`, `updateUser`, and `deleteUser` one-argument forms (`allEntries = true`). `CustomerController` calls `createUser(customer, tenantWide, …)`, `updateUser(id, customer, tenantWide)`, and `deleteUser(id, tenantWide)`. Those overloads are not annotated, so a customer save from the screen does not clear the map.

Customer impact: a receptionist can keep seeing a customer list from before a create or edit, until the process restarts. This is a correctness bug, not a latency win.

### High — choosing a customer on a bill walks every order page

`order.service.ts` `getOrders()` (line 2266) walks `GET /orders?page=&size=200` until the shop total is reached, or 50 pages (10,000 orders). The order form calls it when a customer is selected, and edit mode calls it again. The list screen itself is paged at 25 and does not do this.

The order API has no customer-id filter on that walk. The UI downloads the shop, then filters. Plan for `TRUST-POLY-01` (162 orders): the list query reads all 162 rows via `ix_orders_tenant_shop_order_date`, filters `deleted_at`, and top-N sorts by `id`. Execution 26 ms. A customer filter on top of that removed 137 of 162 rows in 1 ms. At this volume the database is fine. The design still moves the whole shop to the browser, and the payload includes lines (42 KB for 25 orders on the small demo shop).

### High — stock search and login sync do more work than the screen shows

Stock list search calls `getStocksPage` on every keystroke, with no debounce and no cancellation, so an older response can overwrite a newer one (`stock-list.component.ts`).

Login sync also pulls unpaged stock and up to 40 sequential customer pages (`getAllCustomersForCache(100, 40)`). Effective-config is fetched again when the shop changes, and it is not cached in the shop service. Warm median was 127 ms; the first call was 6.2 s.

### High — production shape is one small JVM per service

`docker-compose.ec2-rds.yml` defaults: one container each, heap `-Xmx256m`, container 400m, gateway heap 384m / 640m, Hikari max 3, Redis 96 MB `allkeys-lru`. The 23 Sep 2026 host note and the local `.env.production` keys (not re-read for secrets) describe the live box as `-Xmx512m`, gateway `-Xmx768m`, pool 5, on one `m7i-flex.xlarge` (4 vCPU, 15 GiB) that also runs school JVMs. This audit did not SSH to the host, so the running values were not re-checked today.

Auth sets `server.tomcat.threads.max` default 200 against that pool of 3–5. Gateway downstream response timeout is 120s. There is no second replica. In-memory maps (login shop status, gateway rate limit, IP allowlist, customer cache) do not survive a second instance.

### Medium — search predicates do not match the indexes that were added for them

`ProductSearchSpecifications` uses `lower(coalesce(column, '')) LIKE '%token%'`. Plan for `lower(coalesce(name,'')) LIKE '%pantop%'` on `TRUST-PHAR-01`: index lookup of the shop, then a filter that discarded 10,022 of 10,025 rows. Execution 8 ms. The same predicate written as `lower(name) LIKE '%pantop%'` used `idx_products_name_trgm` and touched 20 index rows. The index is useful. The specification does not use it. The same `coalesce` / `trim` mismatch is on medicine trigram indexes and on barcode `IgnoreCase` (`UPPER`) versus a `lower(barcode)` index that is in the migrations but not on this local database.

### Medium — this local database is behind the migration files

Checked in `pg_indexes` today:

| Object | In Flyway sources | On this Postgres |
|---|---|---|
| `idx_products_tenant_shop_id`, `idx_products_name_trgm` | yes | yes |
| `idx_products_tenant_shop_barcode` | `product-service` V16 | no |
| `idx_order_items_order_id` | `order-service` V33 | no. `order_items` has only its primary key. A fetch of lines for 25 orders seq-scanned all 1,140 lines (0.5 ms) |
| `idx_orders_tenant_shop_deleted`, unique shop order number | later order migrations | no |
| `orders` index on `customer_id` | not in the migrations either | no |
| `stock` secondary indexes (`ux_stock_tenant_shop_product`, FEFO) | stock migrations | no. `stock` has only `stock_pkey` |
| `flyway_schema_history` | expected | relation does not exist in `productdb` or `orderdb` |

Do not add indexes from the migration list until the target database is inspected. Local drift is not proof that RDS is missing them, and it is not proof that RDS has them.

### Medium — frontend weight and a few leaky subscriptions

`InventoryModule` declares product list, order list, order form, stock, barcodes, and imports together, so the first visit to `/orders` or `/products` downloads that whole chunk. `SharedModule` pulls in `PosBarcodeCameraComponent`, so `@zxing/browser` is on the login graph. Production budgets in `angular.json` are initial warning 1.7 MB / error 2 MB. The built size was not measured.

Order-list text search filters only the 25 rows already loaded. It feels wrong rather than slow. The customer-history picker calls `getCustomersPage` on every change with no debounce. Product export polls every 2s and the interval is not cleared on destroy. Queue TV polls every 5s, which is intentional for a waiting-room display.

Nginx sets a 1-hour cache only on robots, sitemap, and llms. Hashed JS and CSS have no `Cache-Control: immutable`. Gzip is not in the repo nginx file.

### Low — login cost is real on the first call, modest after that

Login does account lookup, lockout check, a shop-status HTTP call (or the 2-minute map), a new `BCryptPasswordEncoder` at default cost, an audit write, and a JWT. Warm median through the gateway was 127 ms (p95 of this tiny sample 148 ms). The first call was 9.4 s. That first-call cost matters at shift start, not on every keystroke.

## Hidden problems that will show up under load

- `pageMatchingCatalog` holds up to 5,000 `Product` entities, including eager `@OneToOne` medicine and auto-part details, on the request thread.
- Customer and account fallback caches are unbounded maps. Account Redis config uses Java serialization, and `PageResponse` is a non-serializable record, so turning `app.cache.redis-enabled` on for account or user is likely to fail the cache put.
- Product `@Cacheable` stores the result of `stripPurchaseRate`. The first caller’s permission decides whether later callers of the same shop and page see purchase cost. The flag is off today, which avoids the leak. Turning it on without a role in the key creates it.
- Every product `@CacheEvict` is `allEntries = true`. One shop’s edit would drop every tenant’s pages.
- Gateway rate limit and login status are JVM-local. A second gateway would not share them.
- No Hikari leak detection is configured. Pool max 2 locally means a stuck request blocks the next catalog call quickly.
- `open-in-view` is false, which is correct. Eager medicine details still inflate list JSON.

## Targets, scored only where we measured

| Target | This laptop, small shop, sequential | Verdict |
|---|---|---|
| Read API warm median under 300 ms | Login 127, products 57, orders 110, stock page 161, effective-config 127 | Met for these calls |
| p95 under 300 ms as a load percentile | Not measured. Sample p95 is not a load p95 | Unknown |
| Cache hit ratio 85–95% | Redis hits 0, misses 0, keys 0. In-process customer map has no metric | Not in effect |
| LCP under 2.5s, INP under 200 ms, CLS under 0.1 | Not measured | Unknown |

The application can feel fast on `GEN-DEMO-01` and still be the wrong shape for `TRUST-PHAR-01`. Round 2 should not start by enabling Redis.
