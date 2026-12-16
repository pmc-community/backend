# backend-template-node: Technical and Business Documentation

A production-oriented Hono API server template with a built-in security and traffic-control layer

- **Repository:** github.com/pmc-community/backend (folder backend-template-node)
- **Runtime / framework:** Node.js 22, TypeScript (ESM), Hono 4
- **License:** MIT, Copyright (c) 2026 PMC
- **Analysed version:** Repository snapshot cloned on 13 December 2026 (commit cd8ae1a, a sync from PMCDevOnlineServices/backend-template@98e8d5f)
- **Scope:** Source review of the Node template only. The sibling FastAPI template (backend-template-py) is out of scope. The server was not executed; statements describe what the code and configuration do.

## Contents

- [1. Executive summary](#1-executive-summary)
- [Part A](#part-a)
- [Business documentation](#business-documentation)
- [2. Business context and problem statement](#2-business-context-and-problem-statement)
- [3. Value proposition](#3-value-proposition)
- [4. Target users and use cases](#4-target-users-and-use-cases)
- [5. Capabilities in business terms](#5-capabilities-in-business-terms)
- [6. Operating model and deployment options](#6-operating-model-and-deployment-options)
- [7. Business risks and limitations](#7-business-risks-and-limitations)
- [8. Recommendations and roadmap](#8-recommendations-and-roadmap)
- [Part B](#part-b)
- [Technical documentation](#technical-documentation)
- [9. Architecture overview](#9-architecture-overview)
- [10. Technology stack](#10-technology-stack)
- [11. Repository layout](#11-repository-layout)
- [12. Request lifecycle and middleware pipeline](#12-request-lifecycle-and-middleware-pipeline)
  - [Route-level stages](#route-level-stages)
- [13. Routing system](#13-routing-system)
- [14. Authentication and authorisation](#14-authentication-and-authorisation)
  - [14.1 API keys](#141-api-keys)
  - [14.2 Scopes](#142-scopes)
  - [14.3 Signed requests (optional, per route)](#143-signed-requests-optional-per-route)
  - [14.4 Client IP resolution](#144-client-ip-resolution)
- [15. Data-driven policy lists and hot reload](#15-data-driven-policy-lists-and-hot-reload)
- [16. Configuration reference](#16-configuration-reference)
- [17. Logging, auditing and error handling](#17-logging-auditing-and-error-handling)
- [18. Build, run and deploy](#18-build-run-and-deploy)
  - [18.1 Local development](#181-local-development)
  - [18.2 Simulated production](#182-simulated-production)
  - [18.3 Build output](#183-build-output)
  - [18.4 Docker](#184-docker)
  - [18.5 Cloudflare Workers](#185-cloudflare-workers)
- [19. Security model](#19-security-model)
- [20. Findings and recommended fixes](#20-findings-and-recommended-fixes)
- [21. Extending the template](#21-extending-the-template)
  - [21.1 Add an endpoint](#211-add-an-endpoint)
  - [21.2 Replace the key store](#212-replace-the-key-store)
  - [21.3 Add a data backend](#213-add-a-data-backend)
  - [21.4 Share limiter state across instances](#214-share-limiter-state-across-instances)
- [22. Operations checklist](#22-operations-checklist)
- [Appendix A. Glossary](#appendix-a-glossary)
- [Appendix B. Method and limits of this review](#appendix-b-method-and-limits-of-this-review)

## 1. Executive summary

backend-template-node is a ready-to-fork starting point for building an HTTP API server. It is built on Hono, a small, fast web framework, and ships with a large set of protective and operational middleware already wired together: authentication with scoped API keys, rate and concurrency limits, request-size and header limits, host validation, suspicious-request scoring, optional HMAC request signing with replay protection, structured audit logging, an overload circuit breaker and graceful shutdown.

A developer adds an endpoint by dropping one file into src/routes. The file path becomes the URL, and the file itself declares whether the route is public or protected, which HTTP method it answers, and which extra checks apply. Operational policy (IP deny lists, allowed hosts, blocked CORS origins, attack-pattern lists) lives in plain text files under `data/` and is hot-reloaded without code changes.

#### Key facts

- What it is: a template, not a product. Teams fork it and replace the example routes with their own business logic.
- What it saves: the repeated, error-prone work of assembling a hardened API baseline for every new backend service.
- Where it runs: fully functional locally (HTTPS with mkcert) and in any Node environment with a filesystem; a Docker image generator targets Ubuntu 24.04. Cloudflare Workers is supported in structure but needs adaptation (keystore and data storage).
- Maturity: a solid and unusually complete security baseline for a template, with several deployment-readiness gaps. The most important are listed in Section 20: the generated Docker image sets an environment value the key store rejects, and secrets can be baked into the image.

Bottom line. The template is a strong accelerator for internal and partner-facing APIs where a single container (or a few containers behind a gateway) is sufficient. Before production use, fix the three high-priority findings in Section 20 and decide how rate-limit and replay state will be shared if more than one instance will run.

## Part A

## Business documentation

## 2. Business context and problem statement

Every new backend service needs the same unglamorous baseline before it can safely face a network: authentication, authorisation, throttling, input limits, logging, health checks, safe shutdown, container packaging. When each team rebuilds this from scratch the results diverge. Some services get rate limiting and others do not; one logs requests in a useful format and another does not log at all; a security review has to start from zero each time.

The template addresses this by providing one reviewed baseline that new services inherit. The cost of a new service shifts from "build and secure the platform, then write the feature" to "write the feature on a platform that is already secured and observable".

## 3. Value proposition

| Benefit | How the template delivers it |
|---|---|
| Faster time to first endpoint | Fork, set .env, add a file to src/routes, restart. Routes are discovered automatically; no router wiring. |
| Consistent security posture | The same middleware order, limits and logging in every service built from it. Reviewers audit one baseline instead of many ad hoc implementations. |
| Lower operational risk | Overload circuit breaker, concurrency caps, timeouts, response-size cap and graceful shutdown limit the blast radius of traffic spikes and slow clients. |
| Policy without redeploys | IP deny lists, allowed hosts, blocked origins and attack-pattern lists are plain text files that are hot-reloaded on an interval. |
| Auditability | Every request produces a structured audit event: request ID, client ID, IP, status, duration, outcome, header anomalies and a structured error code. |
| Low running cost | A single small container; no mandatory database, cache or queue in the default configuration. |
| Portability and no lock-in | MIT license; the key-store and list providers are abstractions, so storage can move from files to a database or object store without touching route code. |
| Partner-ready access control | Per-client API keys with named scopes, plus optional signed requests for sensitive operations such as write endpoints. |

## 4. Target users and use cases

| Audience | Typical use |
|---|---|
| Product and platform teams | Starting point for new internal microservices and partner APIs. |
| Integrators and automation builders | Back-end for workflow tools and AI tool gateways; the built-in /mcp/tools endpoint publishes a JSON catalogue of API tools (name, description, input schema, endpoint) that a tool aggregator can consume. |
| Security and compliance reviewers | A single place to review controls (authentication, throttling, logging) and the data lists that drive them. |
| Small teams without a platform group | A hardened default that does not require specialist knowledge of each attack class to get a safe baseline. |

## 5. Capabilities in business terms

| Business need | Capability | Sec. |
|---|---|---|
| Control who can call the API | API keys stored only as SHA-256 hashes; per-key scopes; failed-login throttling per IP | 14 |
| Protect against abuse and overload | Per-IP rate limit, per-client concurrency, per-key limiter, circuit breaker, request and response size caps, timeouts | 12 |
| Detect probing and scanning | Scoring of scanner user agents and injection-style payloads; log-only by default, blocking by configuration | 12 |
| Prove what happened | Structured audit log per request with error codes and header anomaly detection | 17 |
| Protect sensitive writes | Optional HMAC-signed requests with timestamp window and nonce replay protection | 14.3 |
| Run reliably in containers | Multi-stage Ubuntu image, non-root user, health check, SIGTERM drain | 18 |
| Adapt policy quickly | Hot-reloaded text lists in data/ | 15 |

## 6. Operating model and deployment options

| Option | Fit today | Notes |
|---|---|---|
| Local development | Ready | HTTPS on port 3000 with a mkcert certificate; hot reload through tsx watch. |
| Simulated production (simprod) | Ready | Runs the built bundle from dist/ with production settings; port 80 recommended locally. Uses the file-based key store. |
| Docker on a Linux host | Needs fixes first | Generator produces a hardened Ubuntu image, but the environment value it sets is rejected by the key-store selector, and secrets handling needs attention (Section 20). |
| Cloudflare Workers | Needs development | Entry point and Wrangler config exist; file-based key store and lists must be replaced with a Workers-compatible store (comments in the code say so). |
| Multiple instances behind a load balancer | Needs design | Rate-limit, replay and circuit-breaker state is per-process; a shared store is required for global limits. |

## 7. Business risks and limitations

- Template drift: once forked, services stop receiving baseline improvements automatically. Plan a process for back-porting fixes (see recommendations).
- Per-instance limits: a client can multiply its quota by the number of instances. This matters commercially if limits are part of a service-level or pricing model.
- Key lifecycle is manual: keys are generated by a script and added to a JSON file by hand. There is no rotation, expiry, revocation workflow or self-service portal.
- Security by default needs configuration: several protections (suspicious request blocking, trusted proxies, host allow list) ship in a permissive or example state.
- Dual stacks: the repository also contains a Python/FastAPI template. Keeping behaviour aligned across two stacks is an ongoing cost.
- No automated tests are present in the Node template; confidence in changes rests on manual testing with Postman and the example routes.

## 8. Recommendations and roadmap

| Priority | Recommendation | Outcome |
|---|---|---|
| Now | Fix the Docker and key-store environment mismatch; exclude secrets from images; align the API-key header documentation with the code | A reproducible, safe path from fork to running container |
| Next | Add a production key-store provider (database) and a shared store for rate limits and nonces | Safe horizontal scaling, key revocation and rotation |
| Next | Add automated tests for middleware and a CI pipeline that runs type-check, build and tests | Safe evolution of the baseline |
| Later | Publish the template as a GitHub template repository with a versioned changelog | Easier adoption and back-porting |
| Later | Provide an admin workflow for keys and scopes (issue, rotate, revoke, audit) | Operational self-service and compliance evidence |

## Part B

## Technical documentation

## 9. Architecture overview

The server is a single Hono application. All requests pass through one global middleware chain. Routes are then split into two groups that are registered separately: public routes, which run with only the global chain, and protected routes, which additionally run an authentication-failure limiter and API-key authentication before any route-specific middleware.

```mermaid
flowchart TD
  C["API clients: apps, gateways"] --> E["Edge / proxy: nginx, Cloudflare"]
  E --> H["Hono server (Node 22, ESM)"]
  H --> G["Global middleware chain (20 stages): identity, abuse control, validation, limits"]
  G --> Pub["Public routes: no API key"]
  G --> Pro["Protected routes: auth-failure limit + API key"]
  Pub --> M["Route middlewares (scopes, size, validation, signing...)"]
  Pro --> M
  M --> X["Route processor (business code)"]
```

Figure 1. High-level architecture. Edge or proxy is optional; when present it must be listed as a trusted proxy for client IP resolution to honour forwarding headers.

#### Design principles visible in the code

- Convention over configuration: file path equals URL; a route file exports a typed RouteDefinition.
- Defence in depth: many small single-purpose middlewares rather than one large filter.
- Configuration split: numbers and switches in .env; lists and patterns in data/*.txt.
- Storage abstractions: API keys and lists are accessed through provider functions so that file storage can be swapped out.
- Portability intent: Web Crypto instead of `node:crypto` in the shared code, and `node:fs` loaded only where needed, to keep Cloudflare Workers possible.

## 10. Technology stack

| Layer | Technology | Role |
|---|---|---|
| Language | TypeScript 7, ESM ("type": "module") | Strict mode, target ES2022, JSX via hono/jsx |
| Framework | Hono ^4.13, @hono/node-server ^2 | Routing, context, built-in middleware (request ID, logger, secure headers, CORS) |
| Validation | Zod ^4 with @hono/zod-validator | Request-body schemas (example: user schema with strict mode) |
| Crypto | Web Crypto (SHA-256, HMAC-SHA256); bcryptjs listed as dependency | Key hashing and request signature verification |
| Build | esbuild, tsx | Bundle to dist/ (ESM, code splitting, packages kept external); run TypeScript scripts |
| Runtime | Node.js 22 | Target set in build.ts and Dockerfile |
| Packaging | Docker (Ubuntu 24.04, multi-stage) | Generated by scripts/generate-dockerfile.ts |
| Edge option | Wrangler ^4 (Cloudflare Workers) | wrangler.jsonc with nodejs_compat |

## 11. Repository layout

```
backend-template-node/
  server.ts entry point: middleware chain, route registration, HTTPS/HTTP serve, shutdown
  build.ts esbuild bundling to dist/
  Dockerfile, .dockerignore generated container files
  wrangler.jsonc Cloudflare Workers configuration
  .env.example all runtime settings with comments
  .routeignore files and folders excluded from route discovery
  data/ hot-reloaded text lists (policy)
    general/ cors/ hostValidation/ contentType/ auditLogger/
    duplicateHeaderProtection/ suspiciousRequest/ mcp/tools.json
  scripts/
    generate-routes.ts scans src/routes -> src/routes.generated.ts
    generate-key.ts creates an API key and its SHA-256 hash
    generate-dockerfile.ts builds Dockerfile and .dockerignore from the project
    build-lists.ts normalises, de-duplicates and sorts data/**/*.txt
    postman-pre-request.js example signing script for Postman
  src/
    routes/ endpoint files (file path = URL path)
    routeLoader.ts registers manifest entries with shared middlewares
    routes.generated.ts AUTO-GENERATED route manifest (do not edit)
    middleware/ 25 middleware modules
    keystore/ provider selector + local JSON implementation
    data.provider/ list loading, hot reload, provider abstraction
    helpers/ client IP, server identity, errors, logging
    hooks/ after-function callbacks (example: logEvent)
    config/ allowed HTTP methods, body schemas
    types/ shared TypeScript types
```

## 12. Request lifecycle and middleware pipeline

Global middleware is registered once with `app.use("*", `...) in the order below; order matters because early stages protect later ones. The first stage (graceful shutdown) is only added when `DEPLOY_ENV` is neither `local` nor cloudflare_workers.

| # | Middleware | Purpose and behaviour | Key settings |
|---|---|---|---|
| 1 | gracefulShutdown | After a shutdown signal, answers 503 to all paths except /status while in-flight requests drain. | GRSD_WAIT_FOR_DRAIN_MS |
| 2 | requestId | Hono built-in; assigns a request ID used in logs. |  |
| 3 | logger | Hono built-in console access log. |  |
| 4 | auditLogger | Structured audit event per request with outcome, duration, slow flag, header anomalies and error details. | slowRequestMs option |
| 5 | overloadCircuitBreaker | Global concurrent-request cap and failure tracking; CLOSED, OPEN (503) and HALF_OPEN states. 5xx counts as failure, 4xx does not. | CB_* |
| 6 | ipCustomLimiter | Rejects client IPs or CIDRs in the global deny list. Custom, because the built-in Hono restriction cannot hot-reload lists. | data/general/global-ip-deny. txt |
| 7 | hostValidation | Allow-list of Host / authority values; understands X-Forwarded-Host when the peer is a trusted proxy. | MAX_HOST_LENGTH, host-allow-list.txt |
| 8 | contentTypeLimiter | Policy on Content-Type vs. body presence: a body without a Content-Type, or an unsupported type, is answered 415. | allowed-content-type.txt |
| 9 | concurrencyLimiter | Caps simultaneous requests per client ID (authenticated) or per IP (anonymous). | CO_MAX_ALLOWED |
| 10 | suspiciousRequestDetector | Adds up a score from scanner and malformed user agents, SQL injection, XSS, command injection, path traversal, prototype pollution and suspicious path patterns. Logs at or above the threshold; blocks only if enabled. | SRD_THRESHOLD, SRD_BLOCK_SUSPICIOUS_REQUESTS |
| 11 | duplicateHeaderProtection | Rejects repeated occurrences of protected headers (header smuggling and confusion defence), with an allow-list of headers that may repeat. | protected-headers.txt, allowed-headers.txt |
| 12 | secureHeaders | Hono built-in security response headers. |  |
| 13 | corsSettings | Reflects the request Origin unless it is in the blocked list; credentials enabled; methods and headers from lists. | blocked-origins.txt, allow-*.txt |
| 14 | urlLengthLimiter | Maximum URL length (path plus query). | MAX_URL_LENGTH |
| 15 | headerSizeLimiter | Limits total header bytes, per-value bytes and header count. | DEFAULT_MAX_HEADER_* |
| 16 | paginationLimiter | Parses and caps page, limit and offset; exposes pagination in the context. | PAGINATION_* |
| 17 | queryParameterLimiter | Caps parameter count, key length, value length and total query string length. | DEFAULT_MAX_* |
| 18 | rateLimiter | Fixed window per IP, 100 requests per minute by default; 429 on excess. | maxRqPerMin, minuteInMs |
| 19 | timeoutLimiter | Aborts requests after a timeout and exposes an AbortSignal for downstream calls. | defaultTimeout (30 s) |
| 20 | responseSizeLimiter | Buffers the response and refuses payloads over 10 MB by default. | maxResponseBytesBase |

Not enabled globally: Hono's `csrf()` is present but commented out, because it applies to browser and cookie-authenticated clients and can produce 403 for API clients.

### Route-level stages

For public routes the chain ends after the global stages and the route's own middlewares. For protected routes the loader prepends two shared middlewares, and then runs the route's own list:

| Stage | Middleware | Behaviour |
|---|---|---|
| Shared | authFailureLimiter | If the IP has reached 10 recorded auth failures within a 15-minute window, answers 429 before authentication is attempted. |
| Shared | apiKeyAuth | Reads X-Api-Key: Bearer <key>, hashes it with SHA-256, looks it up in the key store, and sets client = {id, scopes} in the context. Missing or unknown keys return 401 and record a failure. |
| Route | requireScope(...) | All listed scopes must be present on the client, otherwise 403 "Insufficient scope". |
| Route | signedRequestProtection | Optional HMAC-SHA256 request signature with replay protection (Section 14.3). |
| Route | perKeyRateLimiter(n) | n requests per minute per key, for sensitive endpoints. |
| Route | sizeLimiter / noBodyLimiter /jsonOnlyLimiter | Body-size cap measured on a cloned request; reject any body; require JSON. |
| Route | zValidator | Zod schema validation; failures answer 400 with a generic message while details go to the audit log. |
| Route | ipRestriction | Per-route allow or deny list using Hono's built-in helper and the template's client IP resolver. |
| Route | timeoutLimiter(s) | Route-specific timeout that overrides the global value. |

## 13. Routing system

Routes are discovered at build time, not at runtime. `scripts/generate-routes.ts` walks `src/routes` and writes src/routes.generated.ts, a manifest of dynamic imports. It runs on `npm install` (postinstall), before every build and before dev. This avoids filesystem scanning at runtime, which keeps the server compatible with Workers-style bundling.

| File in src/routes | URL | Notes |
|---|---|---|
| status.ts | /status | Public health endpoint; returns {"status":"ok"}. |
| echo.ts | /echo | Protected; requires scope read:echo; no body, no query parameters. |
| whoami.ts | /whoami | Protected; returns server name, client ID, scopes, IP, user agent and geolocation. |
| users.ts | POST /users | Protected; demonstrates IP allow-list, signed requests, per-key limiter, scope write:users, size limit, JSON only, zod validation, 1 s timeout. |
| mcp/tools.ts | /mcp/tools | Protected; scope mcp:read:tools; serves data/mcp/tools.json. |
| test/slow.ts | /test/slow | Public; waits 10 s to test timeouts and graceful shutdown. |
| test/proute/[p1].ts | /test/proute/:p1 | Protected POST; path-parameter example. Folders such as [pa]/[pb].ts give nested parameters. |
| test/page.tsx | /test/page | JSX page example using hono/jsx. |

#### Rules for route discovery

- A folder or file name in square brackets becomes a path parameter: `[id].ts` maps to :id.
- Files named route.ts, `index.ts` (and the .tsx forms) represent their containing folder and add no URL segment.
- Names listed in `.routeignore` (default: schema, types, utils, helpers, __tests__, *.test.ts, *.spec.ts) are skipped, so helper files can live beside routes.
- At startup the loader skips, with a log message: routes that fail to import, invalid definitions, methods not in the allowed list (data/cors/allow-methods.txt), and duplicate method-plus-path pairs.

#### Anatomy of a route file

```
import type { RouteDefinition } from '../types/route';
import { requireScope } from '../middleware/scopes';
import { noBodyLimiter } from '../middleware/noBodyLimiter';

const route: RouteDefinition = {
  routeType: 'protected', // 'public' | 'protected'
  method: 'get', // get | post | put | patch | delete | options
  middlewares: [noBodyLimiter, requireScope('read:echo')],
  processor: (route, c) => { // route = matched path, c = Hono context
    return c.json({ status: 'ok', client: c.get('client').id });
  },
};
export default route;
```

## 14. Authentication and authorisation

### 14.1 API keys

- Generation: `npx tsx scripts/generate-key.ts` creates `sk_live_` plus 48 hexadecimal characters (24 random bytes) and prints its SHA-256 hash. The raw key is shown once and given to the consumer.
- Storage: only the hash is stored. The local key store is a JSON file at `KEYSTORE_PATH` mapping `hash ->` `{clientId`, scopes}. It is validated on first read and then cached in memory.
- Transmission: header `X-Api-Key: Bearer` <raw_key>. The code comments explain the choice: the standard `Authorization` header stays free for user access tokens from browser login flows.
- Abstraction: `src/keystore/provider.ts` selects the implementation by DEPLOY_ENV. Today only `local` and `simprod` are mapped; the production branch is a commented placeholder and the file includes a ready SQL example for a database-backed getAPIKey.

```
// keystore.json
{
  "<sha256-of-raw-key>": { "clientId": "partner-a", "scopes": ["read:echo", "mcp:read:tools"] }
}

curl https://host:3000/echo -H "X-Api-Key: Bearer sk_live_..."
```

### 14.2 Scopes

Scopes are free-form strings attached to a key. A route requires scopes with `requireScope("a"`, "b"); every listed scope must be present (AND semantics). Examples in the template: read:echo, write:users, mcp:read:tools. Failures set an audit error code and answer 403.

### 14.3 Signed requests (optional, per route)

`signedRequestProtection` adds a second factor on top of the API key. The client proves possession of a shared secret and binds the signature to the exact request, which defeats tampering and replay.

```
canonical request =
  METHOD \n PATH \n TIMESTAMP \n NONCE \n SHA256(body)

headers: X-Signature-Timestamp unix seconds
          X-Signature-Nonce unique per request (max 256 chars)
          X-Signature hex HMAC-SHA256(secret, canonical request)
```

- Time window: requests older than 300 s or more than 30 s in the future are rejected (configurable through SIGNRQ_*).
- Replay protection: nonces are remembered in a process-local map with periodic cleanup (60 s) and a cap of 1,000,000 entries.
- Secret lookup: a `getSigningSecret(c, clientId)` callback supplied by the route. The example returns a hard-coded secret for a test client and must be replaced with a real secret store.
- Ordering: must run after `apiKeyAuth` so the client ID is known.
- Limitation stated in the code: not suitable for multiple processes, clusters, replicas or serverless deployments, because nonce state is not shared.
- Tooling: `scripts/postman-pre-request.js` signs requests from Postman for testing.

### 14.4 Client IP resolution

`getClientIP` underpins rate limits, bans and logs, so its trust model matters. If the TCP peer is not a trusted proxy, its address is used and forwarding headers are ignored (this prevents spoofing through X-Forwarded-For). If the peer is trusted, the `X-Forwarded-For` chain is walked from the nearest hop and the first untrusted address is taken; platform headers such as `cf-connecting-ip` are consulted next. Trusted proxies are configured in `data/general/trusted-proxy-ip.txt` and trusted-proxy-cidrs.txt, both empty by default. Behind a load balancer or Cloudflare these must be filled in, otherwise every client appears to have the proxy's IP and shares one rate-limit bucket.

## 15. Data-driven policy lists and hot reload

Operational policy is kept out of code. `src/data.provider/data.ts` declares, per list, a source path for each backend (currently only fs); a loader fills exported arrays, sets and regular expressions that the middleware read. `DATA_SOURCE` selects the backend and `DATA_RELOAD_INTERVAL` (default 1000 ms) controls how often files are checked for changes. A new provider (for example object storage or Durable Objects) is added by creating a folder with a mem-list and sorted-list provider and registering it in `provider.ts` and `providerData.ts` (documented in src/data.provider/readme.md).

| List (under data/) | Used by | Default content |
|---|---|---|
| general/global-ip-deny.txt | ipCustomLimiter | empty |
| general/trusted-proxy-ip.txt, trusted-proxy-cidrs.txt | client IP resolver | empty |
| general/single-ip-headers.txt | client IP resolver | cf-connecting-ip, true-client-ip, fly-client-ip, and similar |
| hostValidation/host-allow-list.txt | hostValidation | example LAN address (must be replaced) |
| cors/blocked-origins.txt, allow-methods.txt, allow-headers.txt | CORS; allowed route methods | example blocked origins; six methods; authorization, content-type |
| contentType/allowed-content-type.txt | contentTypeLimiter | common JSON, text, form, document and binary types |
| duplicateHeaderProtection/*.txt | duplicateHeaderProtection | protected and allowed repeatable headers |
| auditLogger/*.txt | auditLogger | logged, expected, suspicious and forwarding header names |
| suspiciousRequest/*.txt | suspiciousRequestDetector | eight pattern files: SQL injection, XSS, command, path traversal, prototype pollution, scanner and malformed user agents, suspicious paths |
| mcp/tools.json | /mcp/tools route | catalogue of the template's example endpoints |

`npm run build:lists` (run automatically before dev and build) normalises, de-duplicates and sorts every `.txt` file, so large lists can be searched efficiently and diffs stay clean.

## 16. Configuration reference

All settings live in `.env` (template: .env.example). Durations are in the unit shown.

| Variable | Default | Meaning |
|---|---|---|
| SERVER_NAME | backend-template | Name used in logs and the whoami response |
| DEPLOY_ENV | local | local, simprod, production, cloudflare_workers; selects port, TLS, key store and shutdown handling |
| DATA_SOURCE /DATA_RELOAD_INTERVAL | fs / 1000 ms | Backend for policy lists and hot-reload check interval |
| KEYSTORE_PATH | ./keystore.json | Local key store file |
| DEV_PORT / PROD_PORT | 3000 / 443 | Listening ports (local / non-local). Use 80 for simprod; the Docker image sets 3000 |
| maxRqPerMin / minuteInMs | 100 / 60000 | Per-IP request limit and window |
| maxRqAuthFailures / rqFailuresInterval | 10 / 15 (min) | Failed-auth lockout threshold and window |
| maxBytesBase / maxResponseBytesBase | 1024 | Size bases; limit = base x base (1 MB request body in the example; response cap = 10 x 1 MB) |
| DEFAULT_MAX_HEADER_BYTES /_VALUE_BYTES / _COUNT | 16 KB / 8 KB / 50 | Header limits |
| DEFAULT_PER_KEY_MAX_REQUESTS | 10 | Default for per-key limiter on sensitive routes |
| defaultTimeout | 30 s | Global request timeout |
| DEFAULT_SLOW_RESPONSE | 1000 ms | Slow-response reference value |
| DEFAULT_MAX_QUERY_PARAMETERS /_KEY_LENGTH / _VALUE_LENGTH /_QUERY_STRING_LENGTH | 20 / 50 / 500 / 4000 | Query string limits |
| MAX_URL_LENGTH / MAX_HOST_LENGTH | 1024 / 255 | URL and host length limits |
| PAGINATION_MAX_REC_PER_PAGE /_DEFAULT_REC_PER_PAGE /_MAX_PAGES / _MAX_RECORDS | 100 / 50 / 10000 /1000000 | Pagination caps |
| SRD_THRESHOLD /SRD_BLOCK_SUSPICIOUS_REQUESTS | 5 / false | Score at which a request is flagged; whether flagged requests are blocked |
| CO_MAX_ALLOWED | 10 | Concurrent requests per client or IP (also the global cap used by the circuit breaker) |
| SIGNRQ_* | see Section 14.3 | Max age 300 s, max future skew 30 s, nonce length 256, cleanup 60 s, max entries 1,000,000, header names |
| CB_FAILURE_THRESHOLD /_FAILURE_WINDOW_MS /_OPEN_DURATION_MS /_HALF_OPEN_MAX_REQUESTS | 20 / 30000 / 10000 / 1 | Circuit breaker tuning |
| GRSD_WAIT_FOR_DRAIN_MS | 5000 | Drain wait in the shutdown middleware |

## 17. Logging, auditing and error handling

- Audit events are JSON-shaped objects with: server name and IPs, timestamp, request ID, method, path, status, duration, client ID, IP, user agent, selected headers, header anomalies (unexpected, suspicious, oversized, invalid, conflicting, duplicate, volume, method override), outcome, slow flag and a structured error. They are written through a proxied `logEvent` function to the console.
- Hooks: functions registered on `proxiedGlobals` are wrapped so that callbacks run after each call with the result and arguments. `src/hooks/hooks-def.ts` shows an example hook on logEvent; this is the extension point for shipping events to a SIEM or queue.
- Error handling: `HTTPException` returns `{"error": message}` with its status; anything else returns a generic 500 and is logged. Validation errors return a generic 400 to the caller while Zod issue details are attached to the audit event only. Middleware attach error codes such as AUTH_API_KEY, AUTH_FAIL_LIMITS, `RATE_LIMIT_EXEEDED` (spelled so in code), `IP_NOT_ALLOWED` and VALIDATION_FAILED.
- Principle: clients see minimal information; operators see full detail in the audit log.

## 18. Build, run and deploy

### 18.1 Local development

```
npm install # also generates src/routes.generated.ts
# edit .env and package.json name
mkcert -install
mkcert localhost 127.0.0.1 <LAN_IP> # rename outputs to cert.pem and key.pem
npx tsx scripts/generate-key.ts # add the printed hash to keystore.json
npm run dev # https://localhost:3000, tsx watch
```

In local mode the server uses `node:https` with `cert.pem` and `key.pem` (TLS 1.2 minimum). In every other mode it serves plain HTTP on the assumption that TLS terminates at a proxy or load balancer. The README notes the certificate must be regenerated whenever the local IP changes. Because `tsconfig.json` is already in the repository, README steps 6 and 7 are not needed.

### 18.2 Simulated production

Set `DEPLOY_ENV=simprod` and PROD_PORT=80, then `npm run` start. This builds, then runs `dist/server.js` with graceful shutdown active. To test draining, call `/test/slow` and stop the server; the request should still finish with 200.

### 18.3 Build output

`npm run build` cleans dist/, bundles `server.ts` with esbuild (ESM, Node 22 target, splitting on, dependencies external), copies `data/` and copies *.pem, `keystore.json` and `.env` into dist/. Because dependencies stay external, `dist/` needs `node_modules` and the root `package.json` at runtime.

### 18.4 Docker

`npx tsx scripts/generate-dockerfile.ts` inspects the project (Node major from build.ts, default Ubuntu 24.04, port 3000) and writes `Dockerfile` and .dockerignore. Options: --node, --ubuntu, --port, --exclude-secrets, --out, --force.

| Stage | Content |
|---|---|
| base | Ubuntu 24.04 plus Node.js 22 from NodeSource; curl and gnupg purged afterwards |
| build | npm ci --ignore-scripts, copy sources, npm run build |
| prod-deps | npm ci --omit=dev (runtime dependencies only), cache cleaned |
| runtime | Non-root system user (uid 10001); copies node_modules and dist; working directory /app/dist; NODE_ENV=production, DEPLOY_ENV=production, PROD_PORT=3000; TCP health check every 30 s; CMD node server.js with Node as PID 1 handling SIGTERM |

The TCP health check was chosen deliberately: it is independent of authentication, host validation and rate limits, so it cannot fail because of policy.

### 18.5 Cloudflare Workers

`server.ts` exports `{ fetch: app.fetch }` and skips the Node listener when DEPLOY_ENV=cloudflare_workers. `wrangler.jsonc` enables nodejs_compat, observability and smart placement. The README states that Workers deployments require code to manage API keys and other middleware data without node:fs; the key-store and data-provider abstractions are the places to do this.

## 19. Security model

| Threat | Control in the template | Residual consideration |
|---|---|---|
| Credential guessing | High-entropy keys, hash-only storage, per-IP failure lockout (10 per 15 min) | Lockout is per process and per IP; shared NATs are affected together |
| Privilege escalation | Scopes checked per route with AND semantics | Scopes are strings only; typos fail closed (403), not open |
| Request flooding, slowloris-style load | Rate, concurrency, timeout, header and URL limits, circuit breaker | Network-layer attacks need an upstream WAF or CDN |
| Injection and scanning | Pattern scoring over URL, query, headers and user agent; Zod validation on bodies | Detector is log-only by default; pattern scoring is a heuristic, not a substitute for output encoding and parameterised queries |
| Header smuggling and confusion | Duplicate-header protection, header anomaly detection, host validation | Allow-lists must match the real deployment hostnames |
| Replay and tampering of writes | HMAC-signed requests with nonces and time window | Single-process nonce store |
| IP spoofing | Forwarding headers trusted only from configured proxies | Proxy lists are empty by default; must be filled in behind a proxy |
| Information leakage | Generic client errors; details only in audit log; secure headers | Console logs may contain headers; control log access |
| Resource exhaustion by large payloads | Request and response size caps, pagination caps, query limits | Response limiter buffers the whole response in memory |
| Secret exposure | Hashed keys; .env, *.pem and keystore*.json are git-ignored | See finding on Docker secrets (Section 20) |

## 20. Findings and recommended fixes

The following items come from reading the source. Severity reflects the effect on a production deployment of an unmodified fork.

| # | Finding | Evidence | Sev. | Recommendation |
|---|---|---|---|---|
| 1 | Docker image cannot start protected routes | The Dockerfile sets DEPLOY_ENV=production. keystoreProvider() handles only local and simprod and throws "Unsupported DEPLOY_ENV" otherwise; apikey.ts calls it with top-level await at import time. | High | Implement and map a production key store (database), or map production to a supported provider until then. Add a startup self-test in CI that boots the container. |
| 2 | Secrets can be baked into the image | .dockerignore does not exclude .env, keystore.json or *.pem; the build copies them into dist/ and the image copies dist/. | High | Generate with --exclude-secrets by default and mount secrets at runtime (or use a secrets manager). |
| 3 | API key header is documented incorrectly | README and generate-key.ts say Authorization: Bearer; the code reads X-Api-Key: Bearer. The CORS allow-headers list also lacks x-api-key. | Medium | Correct the README and script output; add x-api-key (and the signature headers) to data/cors/allow-headers.txt if browsers will call the API. |
| 4 | Per-process state limits scale-out | Rate limits, auth-failure counters, concurrency, circuit breaker and signature nonces are in-memory maps. Matters as soon as more than one instance runs. | High | Move to Redis or another shared store behind the existing abstractions, or enforce limits at the gateway. |
| 5 | CORS is blocklist-based with credentials | Any Origin not in blocked-origins.txt is reflected, with credentials enabled. | Medium | Switch to an allow-list of known origins for browser-facing deployments. |
| 6 | Example values must not reach production | Hard-coded signing secret for testClient and a LAN allow-list in users.ts; example host in host allow-list; example blocked origins. | Medium | Remove or gate the examples; add a startup check that fails when example values are present in production. |
| 7 | Suspicious-request blocking is off | SRD_BLOCK_SUSPICIOUS_REQUEST S=false in the example environment. | Low | Run in log-only mode, review false positives, then enable blocking. |
| 8 | whoami calls a third-party geo-IP service | On non-edge deployments it requests ipapi.co for each call. | Low | Cache or disable in production; consider data-protection implications of sending client IPs to a third party. |
| 9 | No automated tests or CI | No test files or workflow in the folder. | Medium | Add unit tests for key middleware and an integration smoke test; run build and type-check in CI. |
| 10 | Minor script inconsistencies | The start script contains a no-op node -e statement; bcryptjs is a dependency that the reviewed code does not appear to use; error code RATE_LIMIT_EXEEDED and SCOPE_NOT_ENOUFH are misspelled. | Low | Tidy up; fix spelling only together with any log consumers that match on these codes. |

## 21. Extending the template

### 21.1 Add an endpoint

- Create `src/routes/orders/[id].ts` exporting a `RouteDefinition` (see Section 13).
- Choose `public` or protected; for protected routes add `requireScope` and, for writes, sizeLimiter, jsonOnlyLimiter, `zValidator` and optionally signedRequestProtection.
- Restart (or let `npm run dev` regenerate the manifest). The route appears in the startup log as `[routeLoader] [protected] GET` /orders/:id.
- Add the endpoint to `data/mcp/tools.json` if it should be discoverable by an MCP gateway.
- Issue a key with the new scope and add its hash to the key store.

### 21.2 Replace the key store

Create `src/keystore/production/keystore.ts` exporting getAPIKey(keyHash), uncomment the `production` case in provider.ts, and keep the lookup indexed by hash. Add revocation and expiry columns if required; the middleware only needs `{clientId, scopes}` back.

### 21.3 Add a data backend

Follow src/data.provider/readme.md: new folder with a mem-list provider (small lists) and a sorted-list provider (large lists), then update `providerData.ts` and data.ts, and register the backend in provider.ts.

### 21.4 Share limiter state across instances

Each limiter keeps a module-level Map. Replace the map access with calls to a shared store (for example Redis `INCR` with expiry) behind the same function signatures. Do this first for rateLimiter, `authFailureLimiter` and the signature nonce cache.

## 22. Operations checklist

| Before go-live | Done when |
|---|---|
| TLS terminates at a proxy or load balancer; template serves HTTP in non-local mode | External HTTPS works; direct port is not exposed |
| Trusted proxy IPs and CIDRs filled in | Logged IP equals the real client IP |
| Host allow-list contains the real hostnames only | Unknown Host returns an error |
| Production key store implemented; keystore.json not used | Keys can be created, revoked and audited |
| Secrets supplied at runtime, not in the image | Image scan finds no .env, keys or certificates |
| Example routes, secrets and data removed | No testClient secret; /test/* removed or disabled |
| Audit log shipped to central logging | Search by request ID works end to end |
| Limits reviewed against expected traffic | maxRqPerMin, CO_MAX_ALLOWED, timeouts match capacity tests |
| Shutdown tested with a slow request | In-flight request completes with 200 during SIGTERM |

## Appendix A. Glossary

| Term | Meaning |
|---|---|
| Hono | Lightweight web framework built on Web-standard Request and Response objects; runs on Node, Workers, Deno and Bun. |
| Middleware | A function that runs before (and optionally after) a route handler and can reject, modify or log the request. |
| Scope | A named permission attached to an API key, for example write:users. |
| HMAC | Hash-based message authentication code; proves that the sender knows a shared secret and that the message was not altered. |
| Nonce | A value used once; remembering it stops an attacker from replaying a captured request. |
| Circuit breaker | A protection that stops accepting traffic for a short period when too many failures occur, then tests recovery. |
| CIDR | Notation for an IP range, for example 192.168.1.0/24. |
| simprod | Template mode that runs the built bundle locally with production-like behaviour. |
| MCP | Model Context Protocol; the template publishes a tool catalogue (/mcp/tools) that an MCP gateway can read. |

## Appendix B. Method and limits of this review

The review is based on reading the repository contents (configuration, server entry point, routes, scripts, the key store, the data provider and the headers and logic of the middleware modules, including all of the sample routes). The largest modules (audit logger, host validation, signed-request protection) were reviewed through their documentation comments, option types and key code paths rather than line by line. The application was not built or run, no dependency audit was performed, and the Python template was not analysed. Findings should be confirmed by running the server and the Docker build before acting on them.
