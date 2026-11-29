# SugamFlow caching architecture (Round 1)

Date: 29 Nov 2026. No cache flag, TTL, or key was changed.

A high hit ratio is not the goal of this round. Redis was empty. The customer map can serve stale rows. The product Redis cache, if switched on as it is written, can serve one role’s purchase cost to another role.

## What is cached today

| Data | Where | Key | TTL | Invalidation | Shared across JVMs | Isolation |
|---|---|---|---|---|---|---|
| Product pages `products-page-v3` | Redis only if `app.cache.redis-enabled=true`. Default false. Fallback map exists but the `@Cacheable` condition skips it | tenant, shop, tenantWide, catalog, page, size, search, sort, status. No role | 10 min when Redis is on | `@CacheEvict(allEntries=true)` on product writes | Redis would be. Flag is off on the running product container | Tenant and shop are in the key. Purchase-rate stripping is inside the cached method |
| Customer pages `customers-page`, `customers-cursor` | `ConcurrentMapCacheManager` when Redis flag is false. `@EnableCaching` is on | tenant, shop, tenantWide, page, size, search, sort. No role | None on the map. 5 min if Redis is on | `allEntries` on the one-argument create/update/delete only | No | Tenant and shop in the key. Permission check is inside the method, so a hit skips it |
| Account pages | Same pattern as customers | tenant, shop, query | None on the map. 5 min on Redis | `allEntries` on annotated methods | No | Same gap. Redis serializer is JDK, and `PageResponse` is not `Serializable` |
| GST slabs and HSN rates | Map by default. Local compose defaults GST Redis on. EC2 gst service does not set the flag | slab: tenant + code + date. HSN: code + date | 6 h on Redis. None on the map | `unless` null. No shop dimension on HSN | Redis only when the flag is on | HSN table is global, not per shop. Slab key includes tenant |
| Login shop status | `ShopLoginGuard` `ConcurrentHashMap` | shop id | 2 min | time-based | No | Shop id |
| Gateway login rate limit | in-memory timestamps | client IP | 60 s window, 30 requests | overwrite | No | Not a data cache |
| Effective config, display layout | Angular service fields | shop id | until shop change. `ensureLoaded()` refetches config | replace on shop change | browser only | Shop id |
| In-flight GET | Angular `InFlightRequestInterceptor` | method + URL | until that response finishes | delete in `finalize` | tab only | URL only. Shop headers are not in the key |
| Medicine search | `Map` in `medicine-search.service.ts`, max 100 | search text, not shop | 60 s search, 5 min bootstrap | size cap | tab only | Not shop-scoped |
| Billing catalog | Dexie `sf_{tenantId}_{shopId}` plus the in-memory download | tenant and shop in the database name | until next sync | overwrite | browser only | Database name is scoped |
| Product-list stock rows | component field | none | 15 s | replace | component only | Not keyed by shop. Component does not listen for shop change |
| Low-stock ignore | `sessionStorage` | shop, branch, product | 24 h | time | tab | Scoped |
| Business-type catalog | `localStorage` | platform | none | replace | browser | Not per shop. It is platform reference data |
| Auth session | `localStorage` `auth-access-token`, `auth-session` | browser | JWT `exp` | logout on 401 | browser | Must stay private |
| Service worker | `ngsw-config.json` | app shell, `/assets/**`, and lab read APIs only | lab freshness max 6 h, 80 entries | Angular SW | browser | Product, order, and stock are not data-cached |
| Nginx | `scripts/sugamflow-ui-www.conf` | robots, sitemap, llms | 1 h public | time | edge | Hashed bundles have no cache header |
| Redis itself | container `sumanthakur30-redis-1` | none in use | n/a | n/a | n/a | Measured: hits 0, misses 0, evicted 0, expired 0, `DBSIZE` 0, used memory about 1 MB. Local `maxmemory` is 0. EC2 compose sets 96 MB `allkeys-lru` |

There is no HTTP `Cache-Control` on API responses in the Angular client. Authenticated JSON must stay `private` or uncached if headers are added later. There is no CDN in the repo. There is no read-through or write-behind cache. Product, order, stock, auth, shop, and gateway do not use `RedisTemplate` for sessions or locks. Sessions are JWTs (`security.jwt.expiration=PT8H` on auth).

## Measured cache behavior

On 29 Nov 2026, after the platform was up:

- Product container env: `APP_CACHE_REDIS_ENABLED=false`, Redis auto-configuration excluded, Hikari max 2.
- `redis-cli INFO`: `keyspace_hits:0`, `keyspace_misses:0`, `DBSIZE` 0.

So Redis is not reducing database load. The customer map is the cache that is actually able to serve data, and it does so with no expiry and a hole in invalidation.

`ProductCacheGuard` (`app.cache.redis-enabled` default false) is the condition on the product `@Cacheable`. The fallback `ConcurrentMapCacheManager` is created, but the method does not write it. That is why an empty Redis is consistent with the code.

User and account `@Cacheable` methods have no such guard. The fallback map is live.

## Problems

1. Customer saves from `CustomerController` do not evict. The annotated methods are different overloads (`UserService` around lines 239–245 versus the multi-argument methods the controller calls). Stale customer pages are possible on every running user-service process.
2. A customer-page hit skips `requirePermission`, because that call is inside the cached method. The key has no role. A controller-level check may still run first; this audit did not re-read every customer route annotation. The service method is not a safe authorization boundary once caching is on.
3. Product cache stores the post-strip DTO. `canViewPurchaseRate()` is evaluated only for the caller who filled the cache (`ProductService.stripPurchaseRate`, around lines 1398–1411). The key has no permission. Enabling Redis without moving that strip outside the cache, or adding the permission to the key, leaks purchase cost inside the same shop.
4. Product, customer, and account eviction clears every tenant. A busy shop’s edits would wipe the cache for everyone, then the next wave of requests would stampede the database.
5. Account and user Redis configs do not use the Jackson serializer that product uses. Enabling Redis for them is likely to throw on put. Product already had to bump the cache name to `products-page-v3` because old entries broke deserialization. Product’s error handler absorbs that. User and account have no `CacheErrorHandler`, so a Redis error fails the request.
6. `pageMatchingCatalog` would cache a truncated 5,000-row view for 10 minutes if Redis were turned on today. Faster wrong totals are worse than a slow correct page.
7. The in-flight interceptor key is `GET` plus URL. Two shops that shared a URL and overlapped in time would share one response. Headers carry the shop. Today’s list URLs usually include shop-specific query state, but the key does not make that guarantee.
8. Medicine-search memory cache is not shop-scoped. Two shops in one browser profile can reuse a 60-second search list.
9. Login sync and Add Order both download the catalog. The in-flight interceptor collapses them only when they overlap. After the first finishes, the second downloads again. Dexie is a third copy.
10. Nginx does not mark hashed `outputHashing: all` files immutable, so returning visitors re-download the bundle.

## Strategy matrix

Do not implement this matrix until Round 2 is approved. TTLs below are proposals, not current settings.

| Data / API | Current cache | Recommended cache | TTL | Invalidation | Priority |
|---|---|---|---|---|---|
| Product page with catalog context | none (flag off) | none until the SQL filter returns a true page | n/a | n/a | Fix the query first. Caching the 5,000-row walk locks in a wrong total |
| Product page, no catalog context, stable filters | none | Redis cache-aside, key = tenant + shop + roleCanSeeCost + page + sort + search hash | 2–5 min | evict that shop’s prefix on product write. Not `allEntries` | High, after the key includes cost visibility |
| Product search typeahead | none on the server. 60s browser map for Rx, not shop-scoped | keep the short browser map, add shop id to the key. Server cache only for exact repeated terms | 30–60 s | shop prefix, or TTL only | Medium |
| Customer page | unbounded JVM map, broken evict | TTL map or Redis, same key plus caller capability if the method still authorizes | 1–2 min | evict the shop prefix from the methods the controller actually calls | Critical, correctness |
| Account page | same as customers | same fix. Do not enable JDK Redis serialization | 1–2 min | shop prefix on the real write methods | High |
| GST slabs / HSN | 6 h Redis or unbounded map | keep. HSN is global reference data | 6 h | explicit evict on rate import | Low |
| Effective config | refetch in the browser | process cache keyed by shop id, short TTL | 30–60 s | evict on plan or override save | Medium |
| Login shop status | 2 min JVM map | keep for one gateway. Move to Redis only if a second auth JVM appears | 2 min | on shop status change | Low |
| Order list, stock balances, bills | none | do not cache | n/a | balances and dues change on every sale | Do not add |
| Dashboard widgets | none, 10 parallel GETs | short per-shop cache for the read-only aggregates only | 30–60 s | TTL. Do not cache the bill itself | Medium, after the list paths are fixed |
| Static JS/CSS | hashed names, no header | `Cache-Control: public, max-age=31536000, immutable` on hashed files. `no-cache` on `index.html` | 1 year / revalidate | new filename on deploy | High, low risk |
| API JSON | no header | `Cache-Control: private, no-store` on authenticated responses | 0 | n/a | Medium, prevents a shared proxy from storing bills |

Cache-aside fits product and customer pages once invalidation is shop-scoped. Read-through is not worth a new library for one repository. Write-through and write-behind are a poor fit for billing: a sale must hit Postgres before the bill is acknowledged. Redis as a shared cache is justified only after the product flag can be turned on safely, and only because more than one product JVM may exist later. Today there is one JVM, and the flag is off.

If Redis is down, product already falls open to the database when the flag is on. User and account do not. Leave their Redis flag false until they have the same error handler and a serializer that can write `PageResponse`.

## Security rules for any later cache

- Key must include tenant and shop for shop data. HSN is the exception already in the code, because the table is global.
- Key must include whatever changes the body. Purchase-rate visibility changes the product body. Put it in the key, or strip after the cache returns.
- Do not put JWTs, passwords, or full patient charts in Redis.
- Do not send `Cache-Control: public` on `/api/`.
- `allEntries = true` on a shared cache is a cross-tenant flush. Replace it with a shop prefix before relying on the cache under load.
- Stampede: a shop-wide flush plus 25 parallel catalog calls is the stampede already present in the UI. Fix the fan-out before adding a cache in front of it.
