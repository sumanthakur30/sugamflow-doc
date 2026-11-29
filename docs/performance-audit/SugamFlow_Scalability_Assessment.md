# SugamFlow scalability assessment (Round 1)

Date: 29 Nov 2026. The concurrent-user numbers below are hypothetical. Nothing in this round was load-tested at 100, 500, 1,000, or 5,000 users. Local evidence is one laptop, one container per service, pool size 2 on product, and sequential calls.

## What the running shape actually is

Production compose (`docker-compose.ec2-rds.yml`) is one container per service, RDS Postgres, Redis internal, gateway published on 9090. Default heap in that file is `-Xmx256m` (gateway 384m) and Hikari max 3. The September 2026 host note describes the live EC2 as a 4 vCPU, 15 GiB `m7i-flex.xlarge` with shop heaps at 512m, gateway at 768m, and pool 5, plus school JVMs and swap already in use. This audit did not log in to the host, so those live numbers were not re-measured today. Both descriptions are one replica.

Local containers measured today match the small-pool end: product Hikari max 2, min idle 0. Redis had no keys and no maxmemory on the local container. EC2 compose sets Redis to 96 MB and `allkeys-lru`.

Auth will accept up to 200 Tomcat threads by default. The database pool next to that is 2–5 connections. Those threads block on Hikari once the pool is busy.

The gateway will wait up to 120s for a downstream call (`spring.cloud.gateway` response timeout). Resilience4j time limiters exist on outbound clients (often 4s, product default 15s, stock-init 45s). They are not attached to gateway routes. A slow catalog walk occupies a Tomcat thread, a pool connection, and a gateway slot together.

There is no horizontal scale in compose: no `deploy.replicas`, no second gateway, no second product JVM. JWT validation in the gateway is stateless, so a second gateway is possible later. These are not stateless:

- login shop-status map
- gateway IP rate limit
- shop IP allowlist
- customer and account `ConcurrentMap` caches
- product in-memory fallback, if it were used

A second instance would disagree with the first on those maps. Redis is the right shared store only after the cache-key and eviction issues in the caching document are fixed. Adding a second JVM before that copies the stale-customer bug.

## What breaks first as concurrency grows

These are estimates from the code and the plans, not measured throughput.

| Load | Likely first limit | Why |
|---|---|---|
| About 10 staff billing at once on a 10,000-SKU pharmacy | Product pool and the catalog walk | Each bill and each login can fire up to 25 product page calls. With a catalog context, each call loads up to 5,000 products. Pool max is 2 locally and 3–5 in the compose defaults. Connections queue at 30s |
| About 100 concurrent users, mixed read | Same pool, plus order-list payloads and the 10-widget owner dashboard | One owner dashboard `forkJoin`s 10 widget calls. Gateway is one Netty process at 384–768m. Still one Postgres |
| About 500 concurrent users | Hikari, then RDS connections, then the single gateway | 15 services times pool 5 is 75 connections before school and hospital. Auth’s 200 threads can ask for far more than 5 connections. Login BCrypt is on the request thread |
| About 1,000 concurrent users | The single EC2 | 4 vCPU and heaps that already OOM’d `reporting-service` (exit 137 in the September note). No replica to shed load. Redis at 96 MB with `allkeys-lru` would evict the cache if it were enabled and busy |
| About 5,000 concurrent users | Not a target for this box | Would need more than one app VM, a larger RDS, pool sizes sized to RDS `max_connections`, and the catalog download removed. Kafka or a new cache tier does not fix a 5,000-row in-memory filter |

Background work that shares the same small pools: stock procurement scheduler (default 30 minutes, plus an evening cron), shop business alerts (default 30 minutes), gateway allowlist poll (60s), subscription lifecycle at night. They are not a queue. They run on the service JVM. A procurement scan that loads all stock for every enabled shop will compete with billing.

File paths that are synchronous on the request thread: product export uses a pool of core 2, max 4, queue 50. Invoice PDF is built in the browser (`html2canvas` plus `jspdf`), which keeps the server out of it and will jank the billing PC instead. Product import Rabbit is off unless `product.import.queue-enabled=true` (EC2 default false).

## Single points of failure

| Piece | Effect if it stops |
|---|---|
| The one EC2 | Shop, school, and gateway go together. Documented swap pressure |
| RDS | Every service stops. Separate databases on one instance still share the instance |
| The one gateway | UI proxy has nowhere else to go. Nginx has no backup upstream in the repo file |
| Postgres on the laptop | SEQ 00 refuses to start the stack. Already observed |
| Redis | Product flag is false, so product keeps working. User and account use the in-memory map when the flag is false. If the flag is turned on without an error handler, user and account requests fail when Redis fails |
| Eureka | Clients cache the instance list for 10s in the gateway. A longer discovery outage drops new calls |

Docker service start from a non-admin shell can also fail the same way Postgres did (`Cannot open com.docker.service`). The engine was already running in the successful SEQ 00, so the stack came up. That is an operations footgun, not a capacity limit.

## Horizontal scale, when it is actually needed

Not now, and not by adding Kafka.

1. Remove the catalog fan-out and the Java 5,000-row filter so one product JVM with a pool of 5 can serve a pharmacy bill.
2. Fix customer-cache eviction so a second user-service would not serve stale rows from its own map. Until then, stay at one user-service.
3. A second gateway is the first replica that fits the architecture, because JWT checks are local. Rate limits would reset per gateway. That is acceptable for login throttling. It is not acceptable for the customer map.
4. A second product JVM needs the Redis cache either off on both, or on with shop-scoped eviction and purchase-rate in the key. The flag is off today. Leave it off until those keys exist.
5. RDS `max_connections` must be counted before any pool increase. Raising every service from 5 to 20 on one instance is how the database becomes the outage.

## Memory

Product list responses include eager medicine and auto-part rows. `pageMatchingCatalog` retains up to 5,000 of those entities per request. A 256–512 MB heap with several of those requests, plus export jobs (queue 50), is a credible OOM path. `ExitOnOutOfMemoryError` is set in the EC2 compose options, so the container dies instead of limping. That matches the reporting-service exit 137 already on record.

The Angular billing PC holds the same catalog in memory and in Dexie. A 10,000-product download is a browser cost, not only a server cost. It was not measured in a browser in this round.
