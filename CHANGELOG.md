# Changelog

All notable changes to `@lyra-js/core` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Planned
- **3.0** - Flips the 2.6 opt-in defaults (`"di discovery"` strict, `"strict routing"` false, `"send"` standard) and
  makes `QueryBuilder.execute()` answer the rows.
- **`generated: "uuid7"`** - Time-ordered UUIDs (RFC 9562 v7): random v4 keys scatter inserts across InnoDB's clustered
  index, which slows inserts and bloats pages on large tables. To list in LYRAJS_IMPROVEMENT.md.

## [2.7.0]

### Security
- **Vulnerable dependencies (F31)** - `nodemailer` ^8.0.7 → **^10.1.4** and `mysql2` ^3.14.1 → **^3.27.0**: every
  `nodemailer` below 10.1.4 has advisories (high among them: header / address parsing that let crafted values add
  recipients or headers, CRLF in `List-*` comments, quadratic parsers); `mysql2` up to 3.24.6 allows SQL injection
  under the `NO_BACKSLASH_ESCAPES` SQL mode, and older 3.x leaked the password through an auth plugin downgrade.
  `npm audit --omit=dev` lists no high or critical issue left. The public API of `Mail` / `mailer.send()` is
  unchanged: nodemailer 9's change (TLS checked when *fetching* remote content: attachment URLs, OAuth2) and 10's
  (Node.js 20 or newer, own TypeScript types) don't touch the SMTP options or message fields LyraJS uses. Checked
  with a real email through a test SMTP (display-name sender, Reply-To, Cc / Bcc, HTML + text, List-Unsubscribe with
  one-click Post, priority, PDF attachment from a Buffer, SMTP AUTH). `@types/nodemailer` dropped (nodemailer ships
  its types; `Transporter` is now typed as an SMTP transport, `mailer.send()` answers `SMTPSentMessageInfo`).

### Added
- **`socket_path`, `ssl` and `allow_public_key_retrieval` in `config/database.yaml`** - mysql2 3.26+ refuses to fetch
  MySQL 8's RSA public key over a plain TCP connection, which MySQL 8's default authentication
  (`caching_sha2_password`) needs until the server has cached the password: **after each MySQL 8 restart, an app
  connecting over plain TCP is refused** (`PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED`) until something logs in through TLS or
  the socket. MariaDB and MySQL 5.7 aren't concerned. Use one of:
  - `socket_path: "%env(DB_SOCKET_PATH)%"` - the server's Unix socket, when the app and the database share a machine
    (the socket counts as secure: no TLS, no key retrieval needed; `host` / `port` are then unused). The best set-up.
  - `ssl: "%env(DB_SSL)%"` - `true` (certificate checked against Node's CAs) or `{ ca: "path/to/ca.pem",
    reject_unauthorized: true }`.
  - `allow_public_key_retrieval: "%env(DB_ALLOW_PUBLIC_KEY_RETRIEVAL)%"` - `true` accepts that someone on the network
    path could substitute the key and recover the password. Default `false` (mysql2's).
  Empty values (unset env variables) mean "not set"; a wrong value (`ssl: on`, an unreadable CA file, an unknown `ssl`
  key) stops the app at startup naming the setting. The refused connection's error now ends with a hint naming the
  three settings. The same options apply to Maestro's commands that open their own pool (`make:migration`,
  `migration:fresh`, `migration:squash`, `create:database`, `show:backups`, `restore:backup`, `cleanup:backups`). `createDatabasePool()`,
  `resolveConnectionOptions()`, `addConnectionHint()` and `DatabaseConnectionOptions` exported. Template:
  `database.yaml` documents the three keys, `.env.example` has them empty.

### Changed
- **MariaDB: JSON values computed in SQL arrive decoded** - With mysql2 3.24+ (what apps already resolved from
  `^3.14.1` since its release), `JSON_EXTRACT(...)` and other JSON-typed expressions are decoded on MariaDB as they
  always were on MySQL (`1`, not `"1"`); JSON columns were already decoded by LyraJS (F30). `JSON_UNQUOTE(...)` is
  still text on both.

### Upgrade
- **MySQL 8 apps**: set one of `socket_path`, `ssl` or `allow_public_key_retrieval` (above), or the first start after
  a database restart fails. Apps whose lock file already resolved mysql2 3.26+ (e.g. after `npm audit fix`) have the
  problem today and only connect while the server's cache is warm. Nothing else changes for apps.
  Thinknaps (already resolves mysql2 3.27.0 inside the core, so concerned today): on MySQL 8, add `socket_path` (API
  and database on the same machine) or `ssl` to its `config/database.yaml` and the variable to its `.env` files; no
  code change (its `mysql2` dependency is only used for `mysql.escape` in `BackupService`).

## [2.6.2] - 2026-12-30

### Added
- **Database pool size** - `pool_size` in `config/database.yaml` (`pool_size: "%env(DB_POOL_SIZE)%"`) sets the mysql2
  pool's `connectionLimit`, hard-coded to 10 until now. Missing or empty (an unset env variable) keeps 10; a string
  from the env is converted; anything that isn't a positive integer stops the app at startup with
  `database.pool_size must be a positive integer (got ...)`, never a silent fallback. `resolvePoolSize()` exported.
  Template: `pool_size` in `database.yaml`, `DB_POOL_SIZE=10` in `.env.example`. Thinknaps: none to remove (a launch
  need: `DB_POOL_SIZE=30`).
- **`cacheControl` option on `res.sendFile()` / `res.stream()` (I16)** - The whole `Cache-Control` header, e.g.
  `{ cacheControl: "private, no-store" }` for a user's private file (no copy kept by the browser, e.g. on a shared
  computer); it is sent on 200, 206 and 304 answers alike, and `maxAge` / `public` no longer shape the header when it
  is given. An empty value throws (a 500, never an empty header). Without it, the header is unchanged
  (`private, no-cache` by default). Thinknaps: `FileSystemService.streamUserFile` (and `streamInvoicePdf`, same
  pattern: its own headers, `flushHeaders()`, `pipeline`) can become
  `res.sendFile(path, { cacheControl: "private, no-store", contentType, filename })`, which also adds ranges,
  `Last-Modified` and 304s.
- **Error routes receive the thrown error (I15)** - When the error handler forwards a thrown 400 / 401 / 403 / 404 /
  409 / 422 / 500 to the app's `/error/<code>` route, the error is now in `req.error` (`this.req.error` in the
  controller: message, `status`); it is undefined when the route is requested directly. Existing error routes are
  unchanged (they ignore it). Template: `ErrorController`'s 4xx routes answer `this.req.error?.message`, falling back
  to their old text; the 500 route keeps its fixed text (the message can hold internal details). Thinknaps: its
  `ErrorController` (the template's, fixed texts) can take the thrown message the same way; routes that answer
  `res.status(4xx).json({ message })` only to keep their message could throw an `HttpException` instead. Its upload
  limit's 413 has no error route and already answers its message through the JSON fallback.
- **`slice.keyOf(name, ...args)` / `slice.invalidateEntry(name, ...args)` (F28)** - See Fixed.

### Changed
- **The methods that answer return the response (I17)** - `res.json()`, `send()`, `xml()`, `html()`, `text()` and
  `redirect()` returned nothing (`res.status()` already returned the response); they now return `res`, as Express
  does, also when called after the headers were sent. A helper that answers a refusal and returns that value ("the
  answer when refused, else null") is now truthy for its caller: before, `return this.res.status(403).json(...)`
  returned `undefined`, the caller went on, and the refused step ran anyway. The `Controller` helpers that answer
  return it too: `ok`, `created`, `noContent`, `badRequest`, `unauthorized`, `forbidden`, `notFound`, `conflict`,
  `unprocessableEntity`, `serverError`, `respond`, `redirect`, `redirectToPath` (`Response`), and `render` /
  `renderStatic` (`Promise<Response>`, once sent). `Middleware` and `RouteHandler` (and the rate limiter's `handler`)
  accept handlers that return the response (`HandlerResult = void | Response | Promise<void | Response>`, exported),
  so `app.get("/x", (req, res) => res.json(...))` type-checks; the value is ignored at runtime, as before.
  **Upgrade step (types only, runtime unchanged):** a route method declared `: void` (or `Promise<void>`) that
  returns `this.res.status(...).json(...)` or a Controller helper now fails to type-check (TS2322 "Type 'Response' is
  not assignable to type 'void'"): drop `: void` or declare `: Response` (`Promise<Response | void>` when it may also
  `return this.next(error)`). Apps made from an older template have 7 of them in `ErrorController` (`handle404`,
  `handle500`, `handle401`, `handle403`, `handle400`, `handle409`, `handle422`); the 2.6.2 template declares them
  `: Response`. The same goes for a subclass overriding a helper with `: void`. This is the only change apps need.
  Thinknaps: its 7 `ErrorController` methods need the upgrade step; the boolean helper
  `TwoFactorController.firstProof` (`false` once it answered, routes `return` on it) can return the response instead;
  the suite checking a refused step changes nothing stays.

### Fixed
- **Invalidating a slice's entry by its key builder deleted nothing (F28)** - A slice's hook stores its value under
  `[keysPrefix:]<slice name>:<keyBuilder(args)>`, but `schemas.x.keyBuilder(args)` answers only its own part, so the
  documented `invalidateCache(postSlice.schemas.allPosts.keyBuilder())` deleted `all` instead of `post:all` (0 keys;
  the value stayed until its TTL). `slice.keyOf(name, ...args)` answers the hook's full key (the hook builds its key
  with it), and `slice.invalidateEntry(name, ...args)` deletes that entry; an unknown schema name throws.
  `schemas.x.keyBuilder`, `slice.invalidate(...keys)` and `invalidateCache(...keys)` are unchanged (keys as given).
  Thinknaps: none to remove (not affected: its answers are keyed by tag versions, nothing is deleted by key).
- **After a Redis outage, reads resumed before the missed deletes were replayed (F29)** - When Redis answered again,
  the outage ended first, then the deletes queued during it were sent (`on_reconnect: replay`, or the clear): a read
  in between got a value one of those deletes was about to remove, served once more. The outage now stays on (reads
  answer a miss, new deletes are queued) until the replay or clear is done; deletes queued during the replay are
  replayed in turn, then "Redis is back" is logged and reads resume. A replay that fails keeps the outage on and its
  keys, as before; the probe and the client's `ready` arriving together run one replay. Thinknaps: none to remove (not
  worked around; the `cache-redis-down` suite checks the replay itself).

## [2.6.1] - 2026-12-29

### Fixed
- **JSON columns of raw query rows on MariaDB (F30)** - `QueryBuilder` without an entity class (`raw(...).execute()`,
  `fetch()`, `fetchOne()`, builder queries) answered JSON columns as mysql2 gives them: objects on MySQL 8 (native
  JSON), strings on MariaDB (JSON stored as `LONGTEXT`). They now follow the entities' rule: a field whose
  `orgTable` / `orgName` (the real table and column, under column and table aliases) is declared
  `@Column({ type: "json" })` on an entity, and that the server didn't send as native JSON, has a string value parsed
  once (a stored JSON string `"text"` reads as `text`, as on MySQL); invalid JSON is kept, with one warning per column.
  MySQL 8 rows are unchanged (native JSON fields are skipped). Several result sets (multiple statements, `CALL`) are
  decoded with their own fields; write results are left alone. Not covered, as MariaDB sends them without a table and
  column: computed values (`JSON_EXTRACT` is text on MariaDB, decoded on MySQL), derived tables, `UNION`s.
  Entities and raw rows share one rule (`decodeJsonValue`, used by `hydrateEntity`).

### Added
- **`decodeJsonColumns(rows, fields)`** - The same decoding for rows read with `db.query` (`await`; answers the rows,
  decoded in place).
- **`entity_dir` in `config/database.yaml`** - JSON columns are known from the `@Column` decorators of imported
  entity modules; the first time a raw result names a table no imported entity declares, the entity folder is
  imported once (`entity_dir`, relative to the project, default `src/entity`; e.g. `dist/entity` for an app run from
  its build).

## [2.6.0] - 2026-12-28

> Compatible fixes and additions. Changes of behaviour that could break an app ship behind an option or a deprecation
> warning, today's behaviour staying the default: fewer classes injected (F18, `"di discovery"`), trailing-slash routes
> (F11, `"strict routing"`: today's rule by default, a startup warning when two routes would collide), `res.send()`
> output (F15 / F20, `"send"`). Security fixes are stricter by default: see Security.

### Added
- **Repository ordering** - `PaginationOptions` (`findBy`, `findAll`) take `order_by` (an entity column) and
  `order` (`"asc" | "ASC" | "desc" | "DESC"`, ASC by default). `order_by` is checked against the entity's
  `@Column` metadata (or `id`) and anything else is refused; `id` is added as a tie-breaker so pages stay stable.
  `order` without `order_by` sorts by `id`.
- **`Repository.count(criteria?)`** - Number of rows in the table, or of the rows matching the same criteria as
  `findBy` (`await repo.count({ active: true })`).
- **`SortOrder` type** exported with `PaginationOptions`.
- **`AccessControl.hasRole(user, role)`** - True when the user's role is that role or inherits it through
  `role_hierarchy`.
- **Query operators in `findBy` / `findOneBy` / `count`** - `$eq`, `$ne`, `$gt`, `$gte`, `$lt`, `$lte`, `$like`,
  `$notLike`, `$in`, `$nin`, and nestable `$or` / `$and` groups; type `Criteria<T>` (with `CriteriaOperators<V>`).
  `{ $eq: null }` / `{ $ne: null }` give `IS NULL` / `IS NOT NULL`; `$in: []` matches nothing, `$nin: []` filters
  nothing. A plain `null` / `undefined` value still matches nothing, now written `1 = 0` (a missing runtime value
  must never widen a query: see the README). Unknown operators, plain objects / arrays / functions as values and
  operators mixed with plain keys throw before any query (they used to produce queries that matched nothing, e.g.
  `findBy({ id: { $in: [...] } })`, or invalid SQL).
- **`QueryBuilder.fetch<T>()` / `fetchOne<T>()`** - The rows (or the first row / `null`) of a builder or `raw()`
  query, mapped to the entity given to the constructor. `execute()` still answers `[rows, fields]`.
- **Rate limit stores** - `rateLimit({ store })` takes a `RateLimitStore` (`increment` / `reset` / `resetAll`).
  `MemoryRateLimitStore` stays the default (unchanged behaviour); `RedisRateLimitStore({ prefix, client?, namespace? })`
  shares the counters between API processes and across restarts: one atomic script per hit (`INCR`, window expiry
  set on the first hit or when lost), keys `lyra:ratelimit:<prefix>:<key>`. The prefix is required and unique (two
  limiters on one Redis keyed on the same IP would add up each other's counts). The client defaults to the cache
  manager's, looked up at the first hit, so limiters can be created at import time.
- **`rateLimit` options `onStoreError`, `storeTimeoutMs`, `storeRetryMs`** - When the store fails or is slower
  than `storeTimeoutMs` (default 500 ms): `"memory"` (default) counts in memory for the outage and goes back to the
  store when it answers again (tried every `storeRetryMs`, default 5 s); `"allow"` lets requests through uncounted;
  `"block"` answers 503. One warning per outage. With N API processes, the `"memory"` limit is per process during
  the outage (up to N times the limit).
- **Cache manager options** (`redis.yaml` or `app.useCacheManager(options)`) - `cache_prefix` / `prefix` (default
  `lyra:cache:`, every cache key is under it), `on_reconnect` / `onReconnect`: `"replay"` (default: deletes and
  invalidations that failed during an outage are replayed when Redis returns; if more than `replay_queue_size` /
  `replayQueueSize` (default 1000) failed, the cache prefix is cleared instead), `"clear"` (clear the cache prefix),
  `"none"`. Connection: `path` (Unix socket), `username` (or `user`, now passed), `db`, `tls`; empty values ignored.
- **Cache manager exports** - `cacheAccessor` / `CacheAccessor` (with `useClient()`, `getClient()`, `disable()`),
  `buildRedisOptions()`, types `CacheManagerOptions`, `CacheReconnectMode`, `CacheClient`.
- **`Json<T>` / `JsonValue` types** - Type `@Column({ type: "json" })` properties as their decoded value:
  `settings: Json<ExportSettings> | null = null`. Maestro's entity generator now writes JSON columns as `Json`
  (was `string`, which invited `JSON.stringify` before `save()`), and imports it.
- **JSON columns decoded from the entity** - When a row becomes an entity (`find`, `findOneBy`, `findBy`, `findAll`,
  relations, `QueryBuilder` with an entity), a `@Column({ type: "json" })` value is decoded according to the field
  packet: a native JSON column (MySQL) was decoded by the driver and is left alone, a JSON string value included; any
  other column type (MariaDB stores JSON as text) is parsed when it comes back as a string; invalid JSON is kept as a
  string with one warning per column. Raw queries and builders without an entity are left as they come (type them with
  `fetch<T>()`). `hydrateEntity(EntityClass, row, fields?)` exported.
- **Double encoding warning** - Saving a string that holds a JSON object or array to a JSON column logs one warning
  per column (it is stored as a JSON string, as before).
- **`QueriesBatcher` typed results** - `executeAndGetResponses()` answers the awaited types of the constructor's
  queries: a tuple for a literal array (`[UserQuota | null, WorkQuota | null]`), an array for a spread
  (`Shelf[]`). `executeAndGetResponses<T>()` still answers `T[]`; queries added with `add()` aren't part of the type.
  `BatchResults<P>` exported.
- **`QueryBuilder.execute<R = unknown>()`** - Answers `Promise<[R, FieldPacket[]]>`: `const [rows] = await
  ...execute()` needs no cast, using `rows` needs `execute<Row[]>()` or `fetch<T>()`. Existing casts keep compiling.
- **`app.resolve(nameOrClass)`** - A registered service, repository or instance (`mailer`, `logger`, a library
  registered with `app.register`) from outside a request, e.g. in `server.ts` after `listen()`. Throws a clear error
  before registration or for an unknown name.
- **`"di discovery"` setting** - `"legacy"` (default in 2.6) or `"strict"`. Strict injects only discovered classes named
  after their file, extending `Service` / `Repository`, or marked `@Injectable()`. Legacy still injects any other
  exported class, with a deprecation warning once per class naming it and its file; 3.0 makes `"strict"` the default.
- **Composite indexes on `@Table`** - `@Table({ unique: [["requester", "addressee"]], indexes: [["created_at",
  "owner"]] })`, or `{ name, columns }` items. Default name `idx_<table>_<col1>_<col2>` (shortened with a stable hash
  past MySQL's 64 characters, also for single-column names). Checked when the schema is built: unknown columns, empty
  lists, a column listed twice, the same columns or name twice are refused with the entity's name. Migrations add,
  replace and drop them by definition (F12); when a unique index is added to an existing table, the summary prints
  the query that lists the rows that would make it fail.
- **`isUniqueViolation(error, indexName?)` and `ConflictException` (409)** - Repositories throw the driver's
  duplicate-key error unchanged; the helper recognizes it (MySQL 8, MariaDB and 5.7 messages), optionally for one
  index, to answer a 409 or the existing row.
- **Primary key strategies: `@Column({ pk: true, generated })`** - `"increment"` (integer keys by default:
  AUTO_INCREMENT, unchanged), `"uuid"` (a UUID generated on insert; a `char` / `varchar` column of 36+ characters) or
  `false` (assigned by the app; non-integer keys by default). Checked when the schema is built; the generator writes
  AUTO_INCREMENT only for `"increment"` (any primary key got it, which MySQL refuses on a VARCHAR).
- **`Repository.insert(entity)` / `Repository.update(entity)`** - Always insert (the id written when set, generated
  for `"uuid"`, required for an assigned key) / always update by id (answers `null` when no row has that id).
- **`save()` on `"uuid"` and assigned keys** - It decided by `!!entity.id`, so a row with an app-assigned id was never
  inserted (an UPDATE matching nothing, answered `null`). Now, with an id: UPDATE by id, then INSERT if no row
  matched; it never touches another row (a clash on another unique key is thrown as is, see `isUniqueViolation`). A
  primary-key clash on that INSERT means the row exists (a concurrent insert, or `FOUND_ROWS` turned off in the pool
  flags and identical values reporting 0 rows): one more UPDATE, never a loop. Without an id: INSERT with a generated
  UUID, or an error for an assigned key. Auto-increment keys keep today's rule (an id means UPDATE).
- **Middleware placement: `app.use(mw, { name, before, after, first })`** (also with a path) - The built-in global
  middlewares are named (`optionsHandler`, `logger`, `httpRequestMiddleware`, `accessMiddleware`,
  `multipartMiddleware`); an app middleware can be named and placed before / after any named one, or first.
  `app.getMiddlewareNames()` shows the order, `app.removeMiddleware(name)` removes one. An unknown name, a name used
  twice or several placements throw when registered. (Apps edited the private `middlewares` array.)
- **`cors()` options** - `origin` takes a string, a list or a function (a matching request origin is reflected with
  `Vary: Origin`; no match sends no `Access-Control-Allow-Origin`), `methods` / `headers` take lists,
  `maxAge` (`Access-Control-Max-Age`) and `exposedHeaders` (`Access-Control-Expose-Headers`, e.g. `Retry-After` /
  `X-RateLimit-*` readable on a cross-origin 429). `credentials` with the origin `"*"` throws when `cors()` is created
  (browsers refuse it). `UseOptions` type exported.
- **Authentication checks: `app.useAuthChecks({ isUserActive, isSessionActive })`** - Hooks (sync or async) applied
  whenever a token authenticates, inside authentication itself (so `access_control` and `isAuthenticated` see the
  result): `isUserActive(user, context)` false when the account can't sign in (deleted, banned: the app decides),
  `isSessionActive(claims, user, context)` false when the token's session has ended. A refused token counts as signed
  out. A check that throws (its database down) answers **503** (`ServiceUnavailableException`), logged once per
  outage: a 401 would make clients drop their session during a short outage. `isSessionActive` runs on every
  authenticated request (usually one query); LyraJS caches nothing, so a revocation takes effect at once (the
  `useAuthChecks` docs show how an app can cache briefly). Without hooks, nothing changes.
- **`AccessControl.authenticateToken(token, req?)` / `authenticateRefreshToken(token, req?)`** - The same path for code
  outside a request (WebSocket handshakes, jobs, refresh routes): `{ user, claims }`, `null` when refused, and a thrown
  `ServiceUnavailableException` when a check fails (so a caller can tell "refused" from "try again").
- **`req.auth = { claims }`** - The verified token's claims, set with `req.user`.
- **`AccessControl.getNewToken(user, extraClaims?)` / `getNewRefreshToken(user, extraClaims?)`** - The app's claims
  (e.g. `sessionId`) in the token; `id` is always the user's.
- **`requireRole(...roles)`** - Route middleware: 401 without a user, 403 without one of the roles (through
  `role_hierarchy`). `isAdmin` is `requireRole("ROLE_ADMIN")`.
- **`ServiceUnavailableException` (503)**.
- **`await res.sendFile(path, options)`** - Sends a file and resolves when the response finished: type from the
  extension, `Content-Length`, `Last-Modified`, `Accept-Ranges`; a single byte range (206 / 416, honouring `If-Range`
  so two versions of a changed file are never mixed); `If-Modified-Since` (304). `root` refuses paths outside it
  (403); a missing file is a 404. `filename` / `inline` write `Content-Disposition` (non-ASCII names encoded, RFC
  6266). **Caching: `Cache-Control: private, no-cache` by default** (`maxAge` → `private, max-age=…`; shared caches only
  with `public: true`), so a CDN never serves one user's file to another by heuristic caching.
- **`await res.stream(readable, options)`** - Sends a stream (`contentType`, `contentLength`, `filename`, `inline`,
  `maxAge`, `public`), resolves when finished; a stream error after the headers destroys the connection, so a
  truncated file is never taken as complete.
- **`req.rawBody`** - The bytes received (JSON, text, XML, urlencoded; not multipart), e.g. to check a webhook
  signature.
- **`"strict routing"` setting** - `true` (default in 2.6: exact paths) or `false`: `/note` and `/note/` match the same
  route. `listen()` warns about routes that differ only by a trailing slash (they would collide with `false`, the
  default in 3.0).
- **`"send"` setting** - `"legacy"` (default in 2.6) or `"standard"`: `res.send()` sends Buffers as bytes and keeps a
  `Content-Type` already set (defaults `application/octet-stream` / `text/html`), `null` as an empty body. Legacy logs
  one deprecation warning when it sends a Buffer as JSON or replaces a Content-Type; 3.0 makes `"standard"` the
  default.
- **`PayloadTooLargeException` (413)**, **`XmlDtdError`**.
- **`di_discovery` in `config/parameters.yaml`** - The `"di discovery"` rule (`"legacy"` / `"strict"`) can be set
  in the config, so Maestro commands (which don't run `server.ts`) follow it too; `app.setSetting("di discovery", ...)`
  still overrides it. An invalid value throws at startup.
- **Cache `commandTimeout` / `probeInterval`** - `redis.yaml` `command_timeout` or `useCacheManager({ commandTimeout,
  probeInterval })` (see Fixed).
- **`FileManager` file operations (I10)** - `exists`, `stat` (`{ size, modifiedAt, isDirectory, isFile }`), `size`,
  `list`, `read`, `readStream`, `write` (string, Buffer or stream; folders created), `writeStream`, `mkdir`,
  `remove(path, { recursive })`, `copy`, `move` (rename; copy + delete across disks), `resolve(path)`. All relative to
  a root: `uploads/` by default, `fileManager.scope(dir)` for another one (private files, backups, invoices). A
  disk-stored upload (`file.path`) is moved into place, not copied. `safeFileName(name)` and `FileStat` exported.
- **Mail options** - `new Mail(to, subject, html, attachments?, options?)`: `from`, `replyTo`, `cc`, `bcc`, `text`,
  `headers`, `list` (e.g. `List-Unsubscribe`; add `List-Unsubscribe-Post` for RFC 8058 one-click), `priority`; `to`
  accepts a list. `mailer.send()` now answers nodemailer's info (`messageId`, `accepted`, `rejected`). `MailOptions`,
  `MailAddress`, `MailListValue` types; `mail.toMessage()`.
- **Upload limits per route and per request** - `@Post({ path, upload })` / `app.post(path, { upload }, handler)`:
  `maxSize`, `maxFileSize`, `maxFiles`, `maxFields`, `maxFieldSize` (bytes or `"20mb"`, `null` for no limit), or a
  function `(req) => limits` run after authentication and before anything is read (e.g. the signed-in user's plan;
  it may throw an `HttpException` to refuse before reading). Settings `upload max size` / `upload max file size` /
  `upload max files` set the defaults.
- **Disk storage for uploads (opt-in)** - `upload: { storage: "disk" }`: files are written to temporary files
  (`files[].path`, setting `upload dir`, default the OS temp folder) with the same limits checked while writing, and
  removed when the response finishes, the request fails or the client aborts. Memory storage (`files[].data`) stays the
  default.
- **`app.close({ timeout })`** - Stops the server (in-flight requests get `timeout` ms, default 10 s, then the remaining
  connections, e.g. open WebSockets or slow downloads, are destroyed), the scheduler, the cache's Redis connection and
  the database pool; idempotent, always resolves.
- **`app.listen(port, { gracefulShutdown })`** - Opt-in: `app.close()` on SIGTERM / SIGINT, then the process exits.
  `listen(port, callback)` is unchanged.
- **`shutdown()`** - Closes the database pool and the cache's Redis connection, so a script exits by itself.
- **`MultipartUploadOptions`, `RouteUploadOptions`, `AppRouteOptions`, `ListenOptions` types**.
- **`AccessControl.getAccessRule(path)`** - The `access_control` rule that applies to a path, or `null`.
- **`TooManyRequestsException`** - 429 exception carrying `retryAfter` (seconds); the error handler adds
  `retryAfter` to its JSON answer when an exception carries one.

### Changed
- **Cache keys are stored under `lyra:cache:`** (configurable) - Entries written before are not read again (a cold
  cache once after upgrading). Slice `dataKey`s stay the logical keys (`invalidateCache(dataKey)` unchanged).
- **`rateLimit()` middleware is async** - It awaits its store (the request pipeline handles it).
- **`PaginationOptions.page` / `perPage` are optional** - `{}` (or ordering options alone) returns every row
  instead of building `LIMIT undefined OFFSET NaN`; `perPage` alone means page 1; `page` requires `perPage`.
  Calls with `{ page, perPage }` or `false` produce the same SQL as before.

### Fixed
- **A stalled Redis no longer hangs requests** - Cache operations waited on Redis with no limit: a Redis connected but
  not answering (a slow command, a save's fork, a silently dropped network link) left every request that touched the
  cache waiting forever, and a refused connection cost each request up to ~6 s of ioredis retries. Now:
  - each operation has a time limit, **200 ms** by default (`command_timeout` in `redis.yaml`, `0` for none); past it
    a read answers a miss and a write gives up;
  - a timeout or failure starts an **outage** (circuit breaker): operations answer at once without sending anything,
    deletes are queued, one probe command is sent about every second (`probeInterval`), and the first success ends it
    (as does ioredis' `ready`). Only the first request of a stall waits;
  - a client that isn't connected answers misses at once instead of queuing;
  - a `SET` that timed out may still be applied later: its key is queued for deletion, so the worst case is a miss,
    never stale data; a timed-out `DEL` is queued as a failed one was;
  - an outage now also ends without a reconnect: before, a slow-but-connected Redis muted the outage warnings and the
    replay of missed deletes for good;
  - a Redis error reply (`WRONGTYPE`...) logs a warning and is no longer treated as an outage;
  - `disconnect()` (so `app.close()` / `shutdown()`) forces the connection closed when `QUIT` gets no answer.

  The rate limiter keeps its own limit (`storeTimeoutMs`, 500 ms) on the shared client.
- **`fixtures:load` uses the app's dependency injection** - It had its own copy of the old discovery: no built-ins
  (fixtures and the services they use got no `logger`, `mailer`, `fileManager`, `multipartParser`), import errors
  silently swallowed (a service left `undefined`), and a rule of its own. Discovery is now one module shared by the app
  and Maestro: the same rule (`di_discovery`, default `"legacy"`, with **one** summary warning line during
  `fixtures:load`), the same built-ins (plus `bcrypt` / `jwt` when installed, as before), the same warnings naming the
  file that failed. Also:
  - `SET FOREIGN_KEY_CHECKS` and the truncates run on **one** connection (on the pool they could land on different
    ones, so a truncate could fail on a referenced table), and the checks are switched back on even after a failure;
  - the table name is read from the entity class (it was read from an instance, and only worked through the
    lower-cased class name fallback);
  - a failing fixture exits with code 1 (the error printed, no "Fixtures loaded"); the database pool and Redis are
    closed before exiting; module paths use `pathToFileURL`.
- **Importing `@lyra-js/core` no longer keeps a process alive** - The `rateLimiter` cleanup interval (created at
  import) kept scripts running; it and `rateLimitSliding`'s interval are unref'd (scripts call `shutdown()` after using
  the database).
- **Request bodies decoded once** - Chunks were decoded one by one (`body += chunk.toString()`): a multi-byte character
  split between two chunks was broken (and a signature computed on the bytes failed). They are collected as bytes and
  decoded once as UTF-8.
- **Body errors answer 413 / 400** - A body over `request max size` (checked from `Content-Length` before reading, and
  while reading) answers 413, malformed JSON / XML 400 (both were 500). urlencoded bodies are parsed with
  `URLSearchParams` (`+` is a space; a key without `=` was `undefined`).
- **XML bodies are parsed** - The XML parser never parsed anything: every element was returned as the raw text (the
  closing-tag search counted the element's own opening tag), and children, self-closing tags and repeated elements
  were broken too. Now parsed; the predefined and numeric entities are decoded; a DTD or an entity declaration is
  refused (400): nothing is expanded or fetched (billion laughs, XXE).
- **DELETE bodies** - Parsed when the request has one (they were always `{}`).
- **A handler that pipes a stream and returns** - Answered 500 ("completed without calling next()"): a piped response
  now counts as started.
- **Multipart requests are not read twice** - The body parser no longer waits on a multipart body that
  `multipartMiddleware` already read.
- **The first authenticated requests after startup were treated as anonymous** - The project module loader (User,
  UserRepository, AppFixtures) returned at once to any caller arriving while its first load ran, so they got no user
  repository. Every caller now waits for the same load.
- **The app's `cors()` answers preflights** - The built-in `optionsHandler` ran first and answered every `OPTIONS`
  request with `*` and no credentials, so `app.use(cors({ origin, credentials }))` never handled a preflight. A
  `cors()` middleware is now placed right before `optionsHandler` (unless a placement is given), which stays the
  fallback. Error answers (401, 403, 429, 503...) keep the CORS headers set before the error, so browsers show them.
  A single `origin` string is now sent only when it matches the request's `Origin` (it was sent on every response),
  and `Access-Control-Allow-Methods` / `-Headers` only on preflights.
- **Column changes generate SQL** - A changed column type, length, nullability, default or auto-increment produced no
  SQL (a `TODO` in the generator), and a confirmed column rename only a `// TODO` comment: migrations were empty or
  silently incomplete. Now:
  - the comparison reads the full definition (`COLUMN_TYPE`, precision / scale, enum values, unsigned, charset,
    collation, `ON UPDATE`, comment; MariaDB's JSON as `longtext` + `json_valid` check) and compares canonical values:
    display widths, TEXT lengths, `tinyint(1)` booleans, MariaDB's JSON and the servers' default forms are not
    changes, so **a database made by 2.5.1's generator gives an empty diff** (MySQL 8, 5.7, MariaDB);
  - `MODIFY COLUMN` with the full definition; what entities don't model (UNSIGNED, charset, collation,
    `ON UPDATE`, comment) is restated from the database, so MySQL doesn't drop it;
  - confirmed renames are `CHANGE COLUMN old new <full definition>` (MySQL 5.7 / 8, MariaDB); indexes and foreign
    keys follow the column (compared by definition, names ignored); a rejected rename is a drop + add, diffed again so
    the new column gets its own indexes (it was dropped from both lists);
  - foreign keys on a changed column (either side) are dropped before and added back after; a referenced column
    changing type while a referencing one wouldn't match is refused at generation, listing each referencing column
    and the type it should take;
  - narrowing changes (shorter, smaller, lower precision / scale, NULL to NOT NULL, enum values removed, to JSON,
    another type family) mark the migration `isDestructive`; the summary gives, for each, the query that finds the
    rows in the way (or says no single query can check it) and notes that strict mode refuses the migration;
  - the summary notes that MODIFY / CHANGE COLUMN can rebuild the table and lock writes;
  - `down()` restores the previous definitions and names;
  - `CREATE TABLE` / `ADD COLUMN` write the same full definitions, with an explicit `NULL` (MariaDB < 10.10 turned a
    `TIMESTAMP` without it into `NOT NULL` with an automatic default), `VARCHAR(255)` when no size is given, escaped
    enum values, and `AUTO_INCREMENT` only on integer keys.
  `ColumnDefinition` gains `precision`, `scale`, `unsigned`, `charset`, `collation`, `onUpdate`, `columnType`;
  `ColumnChange` gains `fromDefinition`, `toDefinition`, `narrowing` and the `AUTO_INCREMENT_CHANGE` type;
  `ColumnRename` gains `fromDefinition`, `toDefinition`; `SchemaDiff` gains `foreignKeysAroundColumnChanges`;
  `SchemaDiffer.diff()` takes `{ rejectedColumnRenames }`.
- **Column defaults in migrations** - Every default was written `DEFAULT '<value>'`: `BOOL DEFAULT 'true'` was refused
  by MySQL, a quote broke the SQL. Defaults are now written from the column type (`CREATE TABLE` and `ADD COLUMN`):
  bool `1` / `0`, numbers unquoted, strings / dates / enums quoted and escaped (an enum default must be one of
  `enumValues`), `CURRENT_TIMESTAMP(n)` unquoted, TEXT / BLOB / JSON in the expression form `DEFAULT ('...')` (JSON
  encoded), `NULL` on nullable columns. An invalid default throws when the migration is generated, naming the table
  and column. Expression defaults need MySQL >= 8.0.13 / MariaDB >= 10.2: on an older server (read with
  `SELECT VERSION()`), such a default is refused at generation with the minimum versions. The differ compares
  defaults as canonical values, so MySQL's (`1`, `draft`) and MariaDB's (`'draft'`, `NULL`, `current_timestamp()`)
  forms of an unchanged default are no longer reported as changes.
- **`save()` with a plain object** - Saved nothing: the column metadata was read from the object's own class
  (`Object`), so `save({ ...user, is_active: true })` or `save(data)` sent an empty INSERT / UPDATE. The repository's
  entity class is used now; an UPDATE writes only the properties the object has (a partial object no longer resets
  the other columns to the class defaults), and one with only an `id` sends no query. **This makes plain-object
  saves work: never save a request body directly** (`save(req.body.data)`), copy the allowed fields (see the
  README and the template's controllers).
- **Services and repositories get the built-ins** - `mailer`, `logger`, `multipartParser` and `fileManager` were
  registered after services and repositories were injected, so only controllers had them (`this.mailer` was
  undefined in services). They are now registered first; a name the app registered itself (`app.register(x,
  "logger")`) is kept.
- **Discovery registers classes only** - Every exported function of a service / repository file was instantiated
  with `new`: a plain function ran at startup, an arrow function threw and the rest of the file (often the service
  itself) was silently skipped. Functions are now ignored, and a file that fails to load logs a warning with its
  path and error (it was swallowed).
- **Injection never hides an existing member** - An injected name hid a method of the same name on the target
  (`this.passwordResetError is not a function` when a service file exported `PasswordResetError`). A method, or an
  own field whose value isn't `undefined`, is now kept (one warning per class and name); a field declared only for
  typing (`mailer!: Mailer`, own and `undefined` under `useDefineForClassFields` / ES2022 targets) is still injected.
- **`app.register(SomeClass)` without decorator** - Registered nothing; the type is now inferred (repository when it
  extends `Repository`, service otherwise).
- **`LyraConsole` methods accept any value** - `log`, `info`, `warn`, `error`, `success`, `debug` took `string`s only
  (`LyraConsole.error("Failed:", error)` with a caught `error` was a type error) and printed an `Error` as `{}`. They
  now take `unknown` values: an `Error` prints its stack (its name and message in production), other objects as JSON.
- **Cache operations never throw** - `set`, `delete`, `increment`, `decrement`, `clear` threw when Redis was
  unreachable (failing the request), while `get` answered a miss. Every operation now answers its fallback (miss,
  `0`, `false`, `-2`) and logs one warning per outage.
- **Cache TTL "forever"** - Sent `SETEX key -1` (a Redis error): now stored without expiry. An invalid TTL string
  (e.g. `"2h"`) was stored without expiry, silently: `createCacheSlice` now throws on it, and `set()` logs a warning
  and doesn't cache. `strToTTL()` throws on an invalid string (it answered `undefined`).
- **`cacheAccessor.clear(pattern)`** - Used `KEYS` (blocks Redis) and defaulted to `"*"`, which deleted every key of
  the database: it now uses `SCAN`, requires a pattern, matches under the cache prefix only, and never deletes rate
  limit counters (even with a cache prefix that contains them).
- **`CacheHookResult.cachedData`** - Typed as a function, it is the cached value: now `T | null`.
- **Cache manager imports** - It imported the whole framework (`"../"`), which read `config/*.yaml` on import.
- **`MemoryRateLimitStore` timer** - Unref'd, so it no longer keeps a script's process alive (part of F14).
- **`save()` INSERT no longer replaces `content` with `{}`** - The insert branch wrote `JSON.stringify({})` for any
  column named `content`, whatever its type and value (a note's text was lost until the next update). The values
  given are now inserted as given, formatted like the update does; a column the entity leaves unset (absent or
  `undefined`) is left out of the INSERT so the database applies its default or NULL.
- **`QueryBuilder.execute()` with an entity** - It mapped the `[rows, fields]` pair itself (two broken instances);
  it now maps the rows inside the pair.
- **`QueryBuilder.where` / `andWhere` / `orWhere`** - `IN` / `NOT IN` wrote `IN ?` (invalid SQL with a list): now
  `IN (?)`, with an empty list matching nothing (`NOT IN`: nothing filtered). `IS NULL` / `IS NOT NULL` no longer add
  a parameter. `WhereOperator` type exported.
- **`findOneBy({})`** - Throws "findOneBy requires at least one constraint" instead of sending invalid SQL.
- **A middleware that answered now stops the request** - In a route's chain (class middlewares, route middlewares,
  controller method) and in the global middlewares, the chain stops as soon as the response is sent, whether or not
  the step called `next()`. Before, a middleware answering `403` without calling `next()` still let the controller
  method run (its writes happened, its answer was lost). A global middleware that answers (CORS preflight, maintenance
  page) now also skips the later global middlewares and routing (no more `ERR_HTTP_HEADERS_SENT` from
  `optionsHandler` after `cors`). `next(error)` after the response was sent is ignored (debug log), not answered
  twice. `executeMiddlewares()` now returns `true` when the response was sent.
- **`isAdmin` throws and honours `role_hierarchy`** - It throws `UnauthorizedException` (401) /
  `ForbiddenException` (403) instead of answering, and accepts roles inheriting `ROLE_ADMIN`
  (e.g. `ROLE_SUPER_ADMIN`). The refusal body is now the error handler's (or the app's `/error/401|403` route).
- **`rateLimit` / `rateLimitSliding` / `rateLimiter` stop the route** - The default handler throws a
  `TooManyRequestsException` instead of answering, so requests over the limit never reach the route.
  The answer keeps `status`, `message` and `retryAfter` (plus the error handler's `path` / `timestamp`) and the
  `X-RateLimit-*` / `Retry-After` headers. A custom `handler` that answers also stops the route.
- **Error answers logged by status** - The error handler logs every 4xx answer (401, 403, 404, 429...) as a
  warning on one line (`[time] METHOD path - status - message`), without a stack; only 5xx answers are logged as
  errors, with User-Agent, IP and the stack (outside production). Same rule in the console and in `logs/*.log`.
- **Logged status no longer `undefined`** - An error without a status (a plain `Error`, such as
  `Cannot set headers after they are sent`) was logged as `- undefined -`; the log now shows the status it is
  answered with (500).
- **Migrations no longer duplicate or silently drop unique indexes** - `CREATE TABLE` wrote `UNIQUE` inline (an
  index MySQL names after the column) and then added `idx_<table>_<column>`, so every unique column got two unique
  indexes, and the next `make:migration` dropped the inline one because indexes were compared by name. Now:
  - unique indexes are only created as `idx_<table>_<column>`;
  - indexes are compared by definition (ordered columns + uniqueness), names second: an index named after its
    column counts as the declared one;
  - a duplicate of a kept index is dropped (one of each identical group always stays), without marking the
    migration destructive; the summary counts them ("31 duplicate unique indexes removed");
  - a unique index the entities don't declare is dropped, marks the migration `isDestructive`, and the summary
    names each one with its table; uniqueness still enforced by a remaining unique index on a subset of its
    columns is not counted as lost;
  - an index of the declared name with another definition is replaced in one `ALTER TABLE ... DROP INDEX, ADD
    INDEX` (a foreign key relying on it is never left without an index);
  - index drops run before column drops, `down()` restores the dropped indexes, and the dry run lists them.
  `IndexToRemove` gains optional `definition`, `reason` and `losesUniqueness`; `IndexToAdd` gains `replaces`.

### Security
- **`FileManager` paths stay inside their root** - `deleteFile`, `getFilePath`, `fileExists` and `uploadFile` joined
  the given name onto `uploads/` unchecked: `deleteFile("../../config/security.yaml")` deleted outside it, and
  `uploadFile(file, { preserveOriginalName: true })` wrote under the client's name, so `../../src/server.ts` wrote
  outside it. Every path is now checked and refused with a `ForbiddenException` (403) when it leaves the root: `../`,
  `..\`, mixed forms, absolute paths, drive letters, UNC paths, NUL characters, and symbolic links (junctions) inside
  the root pointing outside it. The root itself may be a link (e.g. to another disk); other folders go through
  `scope()`. `preserveOriginalName` keeps only a safe base name: no folders, no `< > : " | ? *` or control characters,
  no trailing dots or spaces, reserved Windows names (`CON`, `NUL`, `COM1`...) prefixed with `_`.
- **Mail header values are put on one line** - A CR / LF in a subject, address, `list` value or custom header value is
  replaced by a space when the mail is sent, and a header name that isn't an RFC 5322 token is refused, so no value can
  add a header (`Bcc: ...`). nodemailer already guards these itself; this is a second layer, in case of a transporter
  or nodemailer change.
- **Multipart uploads are limited and streamed** - `multipartMiddleware` buffered the whole request in memory with no
  limit at all (`request max size` didn't apply). The request is now streamed through Busboy with limits checked while
  reading; going over answers **413** and stops keeping the data (the rest is read and discarded up to 1 MB / 5 s, so
  the client sees the answer, then the connection is closed). **Defaults: 50 MB per request, 20 MB per file, 20 files**:
  raise them where needed:

  ```typescript
  app.setSetting("upload max file size", "400mb")                                  // everywhere
  @Post({ path: "/files", upload: (req) => ({ maxFileSize: planLimit(req.user) }) })  // per route / user
  ```

  `req.multipartData` keeps its shape (`fields`, `files[].data`).
- **Rate limits no longer trust client-sent IP headers** - `rateLimit` / `rateLimitSliding` keyed requests on
  `X-Forwarded-For` / `X-Real-IP` taken from any request, so a client changing the header was never limited. They now
  key on `req.ip`: the socket address, or the address your trusted proxies forwarded. **Behind a proxy, add one
  line**, or every client shares the proxy's address (and one rate limit):

  ```typescript
  app.setSetting("trust proxy", 1)                  // one proxy hop (nginx): client IP from X-Forwarded-For
  app.setSetting("client ip header", "x-real-ip")   // optional: if your proxy sets X-Real-IP instead
  ```

  `trust proxy` (read nowhere before) takes `false` (default), `true`, a number of hops, or addresses / CIDRs /
  `"loopback"`, `"linklocal"`, `"uniquelocal"`, like Express; an invalid value throws when set. A request carrying the
  header while `trust proxy` is off logs one warning per process. `req.ip` is new on `Request`, and the error handler
  logs it; `compileTrust()` / `resolveClientIp()` are exported.
- **`access_control` rules enforced as written** - `isRouteProtected` compared the paths the wrong way round
  (`rule.path.startsWith(url)`): a rule on `/api/admin` protected `/api` and `/` but not `/api/admin/users`, and
  roles were looked up in `role_hierarchy` instead of `access_control`, so any valid token passed. Now a rule covers
  its path and every path below it at a segment boundary (`/api/admin` covers `/api/admin/users`, not
  `/api/administrator`), the query string and trailing slashes are ignored, the longest matching rule wins, and the
  user must have one of its roles (through `role_hierarchy`): 401 without a user, 403 without the role (was always
  `401 invalid token`).
- **`accessMiddleware` reuses `req.user`** - It no longer decodes the token and loads the user again after
  `httpRequestMiddleware`, which overwrote anything set on `req.user` in between; it authenticates from the token
  only when nothing did before.
- **Pagination values validated** - `page` / `perPage` were interpolated into the SQL as given. They must now be
  positive integers (numbers, or strings of digits as read from a query string); anything else throws before the
  query runs.

## [2.0.0] - 2026-01-16

### Added

#### Server-Side Rendering (SSR)
- **Template Engine System** - Complete SSR framework with pluggable template engines
- **JSX/TSX Support** - Native support for JSX and TSX template rendering
- **TemplateRenderer** - High-level API for rendering templates with data
- **Template Engines** - Extensible engine architecture for multiple template formats
- **SSR Middleware Integration** - Seamless integration with the server middleware stack

#### Job Scheduler
- **Scheduler System** - Comprehensive cron-based job scheduling framework
- **@Job Decorator** - Decorator for marking classes as scheduled jobs
- **@Schedule Decorator** - Decorator for defining cron schedules on job methods
- **CronParser** - Built-in cron expression parser and validator
- **Job Management** - Start, stop, and manage scheduled jobs programmatically
- **Timezone Support** - Configure timezone for scheduled job execution
- **SchedulerHelper** - Utilities for job discovery and registration

#### Dependency Injection (DI)
- **DIContainer** - Full-featured dependency injection container
- **@Injectable Decorator** - Mark classes as injectable services
- **Container Class** - Service container management and resolution
- **Auto-injection** - Automatic dependency resolution in controllers and services
- **Service Registration** - Register third-party libraries for injection (bcrypt, jwt, etc.)
- **Singleton Management** - Automatic singleton pattern for services

#### Enhanced Server Module
- **LyraServer Class** - New unified server class with modern API
- **createServer()** - Factory function for creating server instances
- **Controller Registration** - Automatic controller discovery and registration
- **Route Decorators** - @Route, @Get, @Post, @Put, @Patch, @Delete decorators
- **Parameter Decorators** - @Param decorators
- **Service Class** - Base class for business logic services
- **Controller Base Class** - Enhanced base class for controllers with DI support

#### Additional Features
- **Rate Limiting** - Built-in rate limiting middleware with configurable options
- **XML Parser** - XML request body parsing support
- **Static File Serving** - Built-in middleware for serving static assets
- **Enhanced CORS** - Improved CORS middleware with more configuration options

#### New CLI Commands
- **maestro make:job** - Generate new job classes for the scheduler
- **maestro make:scheduler** - Generate scheduler configuration files
- **maestro show:schedulers** - List all registered schedulers and their schedules
- **maestro cleanup:backups** - Clean up old database backup files
- **maestro show:backups** - Display available database backups
- **maestro restore:backup** - Restore database from a backup file
- **maestro migration:squash** - Squash multiple migrations into a single migration file

### Changed

#### Server Architecture
- **Server Initialization** - New `createServer()` API replaces manual Express setup
- **Controller System** - Decorator-based controller registration instead of manual routing
- **Middleware Pipeline** - Enhanced middleware system with better composition
- **Configuration** - Server settings now configured via `app.setSetting()`

#### Dependency Management
- **Auto-discovery** - Controllers, repositories, and services are now auto-discovered
- **Injection Pattern** - Constructor injection replaces manual dependency instantiation
- **Service Lifecycle** - Services now managed by DI container with singleton lifecycle

#### Routing System
- **Route Declaration** - Routes defined with decorators instead of separate route files
- **Route Registration** - Automatic route registration from controller decorators
- **Parameter Binding** - Type-safe parameter extraction with decorators

#### Template System
- **View Rendering** - New SSR system replaces basic template rendering
- **Template Location** - Templates now organized in dedicated `src/templates` directory
- **Template Syntax** - Support for JSX/TSX templates with type safety

### Enhanced

#### ORM System
- **Query Builder** - Improved query builder with additional methods and better type safety
- **Repository Pattern** - Enhanced repository base class with DI support
- **Entity Management** - Better entity metadata management and reflection

#### Configuration System
- **Type Safety** - Improved TypeScript types for configuration values
- **Validation** - Better validation for configuration files
- **Environment Variables** - Enhanced environment variable interpolation

#### Mailer System
- **Mail Class** - Enhanced Mail class with more options
- **Transporter** - Improved SMTP configuration and connection management
- **Template Support** - Integration with SSR system for email templates

#### Middleware
- **Error Handling** - Enhanced error handler with better error formatting
- **Request Logging** - Improved HTTP request middleware with more details
- **Authentication** - Better JWT validation and error handling in auth middleware

#### Type System
- **Decorator Metadata** - New types for decorator metadata
- **Server Types** - Comprehensive type definitions for server components
- **DI Types** - Type definitions for dependency injection system
- **Scheduler Types** - Type definitions for job scheduling

### Removed

#### Manual Configuration
- **Manual Service Instantiation** - Services are now auto-injected via DI container
- **Manual Controller Registration** - Controllers are now auto-discovered and registered

### Migration Guide

#### From v1 to v2

See our [migration guide](https://lyrajs.dev/migration-guide/v1-to-v2).

### Breaking Changes

1. **Server Initialization**: The server initialization pattern has changed. Use `createServer()` instead of raw Express.
2. **Controller Registration**: Controllers can now use decorators for route definition.
3. **Dependency Injection**: Services and repositories are auto-injected dependencies.
4. **Route Files**: Separate route files are no longer used. Routes are defined in controllers with decorators.
5. **Service Instantiation**: Manual service instantiation is replaced by DI container.

### Deprecations

- Manual Express app creation (use `createServer()`)
- Manual route file creation (use route decorators)
- Manual service instantiation (use DI container)

---

## [1.1.3] - 2025-12-31

### Previous Version Features

- ORM System with decorators (@Table, @Column)
- Repository pattern with base Repository class
- CLI Tool (Maestro) for code generation
- Configuration management (YAML-based)
- Authentication & Authorization (JWT, RBAC)
- Middleware (access control, error handling, logging)
- HTTP Exceptions
- Email integration (Nodemailer)
- Validator utilities

---

For detailed documentation and upgrade guides, visit [lyrajs.dev](https://lyrajs.dev).
