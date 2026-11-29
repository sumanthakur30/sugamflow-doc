# SugamFlow performance test plan (Round 1)

Date: 29 Nov 2026. This plan is the bar for Round 2. No load test was run for this audit. Do not run the k6 suites against production.

## What a number is allowed to mean

| Kind | Example from this round | How to label it |
|---|---|---|
| Measured, this laptop, sequential | Product page median 57 ms on `GEN-DEMO-01` | “Local sequential sample, n=8” |
| Measured plan | 10,025-row heap scan, 18.5 ms, `TRUST-PHAR-01` | “Local EXPLAIN ANALYZE” |
| Not measured | LCP, k6, RDS, cache hit ratio under traffic | “Not measured” |
| Estimate | Pool of 5 versus 25 parallel catalog walks | “Estimate, not a throughput result” |

A warm median on a 44-order demo shop is not a p95. A single-digit millisecond plan on 10,000 products is not permission to keep a 5,000-row Java loop.

## Baseline already captured (29 Nov 2026, localhost)

Shop for HTTP: `GEN-DEMO-01`, user `demo`, role `SHOP_OWNER`, through gateway `:9090`. Postgres and Redis were up. Product Redis flag was false.

| Scenario | Result |
|---|---|
| Login, 8 sequential | median 127 ms, max 9.4 s on the first call |
| Product page size 25 | median 57 ms, 6.0 KB, max 2.0 s |
| Product search `para` | median 46 ms, 102 B (empty or near-empty; do not use as a heavy-search baseline) |
| Orders page size 25 | median 110 ms, 42 KB, max 8.5 s |
| Stock page size 25 | median 161 ms, 5.2 KB |
| Effective-config | median 127 ms, 4.0 KB, max 6.2 s |
| Unpaged stock | median 39 ms, 5.1 KB (this shop is small) |
| Redis | 0 hits, 0 misses, 0 keys |

Plans: see `SugamFlow_Database_Optimization.md`.

Replace this baseline when Round 2 starts, on the same shops, before the first code change. The HTTP sample must include `TRUST-PHAR-01` (10,025 products), not only `GEN-DEMO-01`.

## Scenarios to run before and after each change

Use a fixed shop list:

| Shop | Why |
|---|---|
| `GEN-DEMO-01` | Small shop. Catches regressions that the large shop hides |
| `TRUST-PHAR-01` | 10,025 products. The catalog bug |
| `TRUST-POLY-01` | 162 orders. Bill history and list payload |

| Id | What the user does | Pass |
|---|---|---|
| T1 | Login | One shop-status call and one login. Record median of 20 after one warmup. No 25-page product burst in the network log |
| T2 | Open product list | One page call, 25 rows. Total matches `count(*)` for that shop. Network has no unpaged `/stock` unless a row on the page needs it |
| T3 | Type a product search | One request after the debounce. `EXPLAIN` uses the trigram index only if M1 has shipped. Until then, record the seq-or-bitmap shape and do not fail the test for it |
| T4 | Open Add Order and pick a customer | No full-catalog download. One customer-scoped order request, not 50 page walks |
| T5 | Open order list | 25 rows. Body smaller after H2. Lines still present on open-one-order |
| T6 | Type a stock search | One request for the final term |
| T7 | Save a customer and reload the customer page | The new customer is on the page without a service restart |
| T8 | Print one invoice | Still produces a PDF. Time is browser time. Do not fail the release on it unless it gets slower by more than 20% |
| T9 | Owner dashboard | Record call count and the slowest widget. No functional change required in the first rounds |

Query count: enable one SQL log sample or a datasource-proxy count for T2 and T4 on `TRUST-PHAR-01` only. The number that matters is “pages of 100 read inside one HTTP call”. Target after C1: 1.

## Load tests, only on a non-production database

Existing scripts:

| File | Shape | Note |
|---|---|---|
| `load-tests/k6/login-concurrency.js` | default 2 VUs, 10 s | Safe first run |
| `load-tests/k6/main.js` | ramp 50 → 120 → 200 VUs, p95 under 1.2 s, fail rate under 3% | Read-heavy. Still too large for a first pass on this laptop |
| `load-tests/k6/db-soak.js` | up to 300 VUs, writes stock | Do not run until C1 is in and the database is a copy |
| `load-tests/k6/app-full-load.js` | 60 VUs or quick 12 | Use the quick profile first |
| `.github/workflows/k6-perf-smoke.yml` | skips unless `K6_BASE_URL` is set | It does not fail the build today |

First load run, after C1 and C2, on local or a staging copy:

1. `login-concurrency.js` at 2 VUs.
2. `app-full-load.js` quick profile (12 VUs, 45 s) against `TRUST-PHAR-01` and `GEN-DEMO-01`.
3. Record p50, p95, error rate, Hikari active connections, and RSS of product-service.

Do not run the 200 VU or 300 VU scripts on the developer laptop while Postgres is the same instance the user is billing against. Do not point `K6_BASE_URL` at `sugamflow.com`.

The README under `load-tests/k6` still mentions SQL Server. The services use Postgres. Treat the scripts as the source of truth and update the README only if a later change is already touching that folder.

## Targets by workload

These are gates for Round 2 comparisons, not a claim that the system meets them under load today.

| Workload | Target | Not a failure |
|---|---|---|
| Login, product page, order page, stock page, customer page | Local sequential median under 300 ms after warmup, on both the small shop and `TRUST-PHAR-01` | First-call JIT or a 9 s cold start, if the warm median holds |
| Those reads under the 12 VU quick k6 | p95 under 800 ms, error rate under 1%, on a staging copy | The repo’s 1.2 s / 3% threshold is for the 200 VU script, which is a later run |
| Product page plan on `TRUST-PHAR-01` | One index range or bitmap for 25 rows, not a 10,025-row heap fetch, after C1 | A trigram miss before M1 |
| Customer save then list | New row visible in-process | A Redis hit ratio. Redis may stay empty |
| Reports, PDF, export, procurement scan | Their own budget. Export may take seconds | The 300 ms read target |
| LCP / INP / CLS | Measure once with Lighthouse on `/login`, `/products`, `/orders`, and Add Order before calling the UI done | A single screenshot |

Browser: Chrome performance panel or Lighthouse, desktop width, throttling off for the first saved run so it can be compared with the API medians. A second run with “Slow 4G” is optional and must be labeled.

Cache: record Redis `keyspace_hits`, `keyspace_misses`, and `DBSIZE` before and after any test that claims a cache change. Today’s baseline is all zeros. If Round 2 does not enable Redis, say so and do not invent a hit ratio. For the customer map, the proof is T7, not a hit ratio.

## Regression rule

A change is not done when the new path is faster and an old path was not tried. For every round, repeat on `GEN-DEMO-01`: login, open products, open orders, open one order, save nothing. If that shop gets slower by more than 20% on the warm median, stop and look before the next item.

Rollback is the git revert of that one change. No cache flag should need to be flipped back if the roadmap order is kept, because Redis stays off.
