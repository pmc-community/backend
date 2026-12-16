# backend-template-py: Technical and Business Documentation

A FastAPI port of the Hono backend template, with the same security and traffic-control layer, a test suite and a Dockerfile generator

- **Repository:** github.com/pmc-community/backend (folder backend-template-py)
- **Runtime / framework:** Python 3 (Ubuntu 24.04 image uses 3.12), FastAPI, uvicorn, Pydantic 2
- **License:** MIT, Copyright (c) 2026 PMC
- **Analysed version:** Repository snapshot cloned on 13 December 2026 (commit cd8ae1a, a sync from PMCDevOnlineServices/backend-template@98e8d5f)
- **Method:** Source review plus execution of the bundled test suite (49 tests) on Python 3.12. The Docker build was not run. Results are in Section 18.

Sibling backend-template-node (Hono/TypeScript) is documented in a separate PDF; this document refers to it where behaviour is shared.

## Contents

- [1. Executive summary](#1-executive-summary)
- [Part A](#part-a)
- [Business documentation](#business-documentation)
- [2. Business context and problem statement](#2-business-context-and-problem-statement)
- [3. Value proposition](#3-value-proposition)
- [4. Target users and use cases](#4-target-users-and-use-cases)
- [5. Capabilities in business terms](#5-capabilities-in-business-terms)
- [6. Operating model and deployment options](#6-operating-model-and-deployment-options)
- [7. Differences from, and fixes to, the Node original](#7-differences-from-and-fixes-to-the-node-original)
- [8. Business risks and limitations](#8-business-risks-and-limitations)
- [9. Recommendations and roadmap](#9-recommendations-and-roadmap)
- [Part B](#part-b)
- [Technical documentation](#technical-documentation)
- [10. Architecture overview](#10-architecture-overview)
- [11. Technology stack and layout](#11-technology-stack-and-layout)
- [12. Request lifecycle and middleware pipeline](#12-request-lifecycle-and-middleware-pipeline)
  - [Route-level stages](#route-level-stages)
- [13. Routing, authentication and authorisation](#13-routing-authentication-and-authorisation)
  - [13.1 Routing](#131-routing)
  - [13.2 API keys and scopes](#132-api-keys-and-scopes)
  - [13.3 Signed requests (optional, per route)](#133-signed-requests-optional-per-route)
  - [13.4 Client IP resolution](#134-client-ip-resolution)
- [14. Data-driven policy lists and configuration](#14-data-driven-policy-lists-and-configuration)
- [15. Operation: startup, shutdown and hooks](#15-operation-startup-shutdown-and-hooks)
- [16. Logging, auditing and error handling](#16-logging-auditing-and-error-handling)
- [17. Build, run and the Dockerfile generator](#17-build-run-and-the-dockerfile-generator)
  - [17.1 Dockerfile generator](#171-dockerfile-generator)
- [18. Verification: test suite results](#18-verification-test-suite-results)
- [19. Security model, findings and fixes](#19-security-model-findings-and-fixes)
  - [19.1 Security model](#191-security-model)
  - [19.2 Findings](#192-findings)
- [20. Extending the template](#20-extending-the-template)
  - [20.1 Add an endpoint](#201-add-an-endpoint)
  - [20.2 Production key store](#202-production-key-store)
  - [20.3 Other extension points](#203-other-extension-points)
- [21. Operations checklist](#21-operations-checklist)
- [Appendix A. Glossary](#appendix-a-glossary)
- [Appendix B. Method and limits of this review](#appendix-b-method-and-limits-of-this-review)

## 1. Executive summary

backend-template-py is a ready-to-fork starting point for building an HTTP API server in Python. It is a faithful FastAPI port of the Hono-based backend-template-node: the same middleware, in the same order, with the same error codes, data lists, hooks, route conventions and scripts. A team that needs the hardened baseline (scoped API keys, rate and concurrency limits, size limits, host validation, suspicious-request scoring, optional HMAC signing with replay protection, structured audit logging, circuit breaker, graceful shutdown) but works in Python gets it without redesigning anything.

Compared with the Node template it adds three things: an automated test suite that starts real uvicorn servers, a Dockerfile generator that reads the live server configuration and refuses to produce an image that could not start, and a list of documented fixes to defects found in the original while porting.

#### Key facts

- What it is: a template, not a product. Teams fork it, replace the example routes with business logic, and keep the baseline.
- Add an endpoint: drop one Python file into app/routes; the path becomes the URL and the file declares its type (public or protected), method and per-route checks.
- Policy without code changes: IP deny lists, allowed hosts, blocked origins and attack patterns are text files in data/, hot-reloaded.
- Verified behaviour: as shipped, 10 of 49 tests pass; 39 fail only because the committed host allow-list does not contain the Host header the tests send. With that one value aligned, 48 pass (Section 18).
- Main caveats: the production key-store branch is not implemented, so the generated Docker image runs in local mode (HTTPS with baked certificates, auto-reload on by default, no graceful drain); secrets are baked into the image by design; all limiter state is per process.

Bottom line. The Python template is the more complete of the two siblings (tests, generator, bug fixes) and is a strong accelerator for internal and partner APIs that run as one process or a few independent containers. Before production use, fix the four high-priority items in Section 19 and decide how limiter state will be shared if more than one instance will run.

## Part A

## Business documentation

## 2. Business context and problem statement

Every new backend service needs the same baseline before it can face a network: authentication, authorisation, throttling, input limits, logging, health checks, safe shutdown and container packaging. When each team rebuilds this, results diverge and each security review starts from zero. Organisations that run both Node and Python services face the duplication twice.

This template offers one reviewed baseline in Python that behaves the same as the Node baseline. A service written in either language gets identical protections, identical log format and identical configuration names, so operations, security review and documentation are shared across stacks.

## 3. Value proposition

| Benefit | How the template delivers it |
|---|---|
| Faster time to first endpoint | Fork, copy .env.example, add a file to app/routes, run. Routes are discovered automatically when the app starts. |
| Same baseline in two languages | Original environment variable names ( minuteInMs, maxRqPerMin ...), error codes, data lists and Postman signing script are kept, so an existing Node deployment guide or .env carries over. |
| Fewer surprises | A bundled test suite exercises authentication, scopes, signatures, limits, CORS, shutdown and logging against a real server process. |
| Safer container builds | The Dockerfile generator validates the configuration first (ports, TLS files, key store, data lists, base image) and fails before a broken image is built. |
| Policy without redeploys | Hot-reloaded text lists for IP deny, hosts, origins and attack patterns. |
| Auditability | A structured audit event per request: request ID, client ID, IP, status, duration, outcome, header anomalies and error codes. |
| Corrected behaviour | Several defects of the original were fixed in the port (Section 7), reducing false rejections and a trusted-proxy parsing bug. |
| Low running cost | One small container; no mandatory database, cache or queue. |
| No lock-in | MIT license; key store and data lists sit behind provider abstractions so storage can move to a database or object store. |

## 4. Target users and use cases

| Audience | Typical use |
|---|---|
| Python product and platform teams | Starting point for new internal microservices and partner APIs. |
| Organisations with mixed stacks | Common security behaviour and operations model across Node and Python services. |
| Integrators and AI-tool builders | The built-in /mcp/tools endpoint publishes a JSON catalogue of API tools (name, description, input schema, endpoint) for an MCP gateway or other tool aggregator. |
| Security and compliance reviewers | One place to review controls and the data lists that drive them. |
| Small teams without a platform group | A hardened default with tests, instead of assembling protections piecemeal. |

## 5. Capabilities in business terms

| Business need | Capability | Sec. |
|---|---|---|
| Control who can call the API | API keys stored only as SHA-256 hashes; per-key scopes; failed-login throttling per IP | 13 |
| Protect against abuse and overload | Per-IP rate limit, per-client concurrency, per-key limiter, circuit breaker, size caps, timeouts | 11 |
| Detect probing and scanning | Scoring of scanner agents and injection-style payloads; log-only by default, blocking by configuration | 11 |
| Prove what happened | Structured audit log per request with error codes and header-anomaly detection | 16 |
| Protect sensitive writes | Optional HMAC-signed requests with timestamp window and nonce replay protection | 13.3 |
| Ship as a container | Generated two-stage Ubuntu image, non-root user, health check, build-time smoke test | 17 |
| Prove it works | Integration and unit tests against real server processes | 18 |

## 6. Operating model and deployment options

| Option | Fit today | Notes |
|---|---|---|
| Local development | Ready | HTTPS on port 3000 with key.pem and cert.pem; uvicorn auto-reload. |
| Simulated production (simprod) | Ready | Plain HTTP, graceful shutdown active, file-based key store. Used by the tests. |
| Docker on a Linux host | Works, with caveats | Generator produces an Ubuntu image. Because no production key store exists, the image runs in local mode with baked secrets (Section 19, items 2 and 3). |
| Cloudflare Workers | Not practical | Code exports the ASGI app for cloudflare_workers but the file-based key store and data lists need replacing, and the pipeline buffers whole responses. |
| Several instances behind a load balancer | Needs design | Rate-limit, replay and circuit-breaker state is in memory (README note 10); share it before scaling out or enforce limits at the gateway. |

## 7. Differences from, and fixes to, the Node original

The port documents behaviour it deliberately changed. These matter for teams running both stacks, because the Node template still contains the original behaviour in the first two cases.

| # | Area | Original (Node) | Python template |
|---|---|---|---|
| 1 | contentTypeLimiter | Treats every non-GET/HEAD request as having a body, so CORS preflights and body-less POST/DELETE can be answered 415 despite the documented policy. | Implements the documented policy: a body exists only when Content-Length is above zero or Transfer-Encoding is present. |
| 2 | hostValidation trusted proxies | Iterates over the characters of the TRUSTED_PROXY_IPS string and snapshots it at start-up. | Parses comma-separated values and reads them per request, so hot reload works. |
| 3 | Peer address | Node server uses the real TCP peer. | uvicorn is started with proxy_headers disabled; otherwise it would rewrite the peer from X-Forwarded-For and defeat trusted-proxy logic. |
| 4 | Graceful shutdown | Process signal handlers in server.ts. | A uvicorn Server subclass: new requests get 503 (except /status), 30 s drain, then stop. |
| 5 | Data lists | Case preserved. | Lower-cased on load; regex patterns must be written accordingly (for example \d, not \D). JS regex literals are translated to Python. |
| 6 | API docs | None exposed. | Off by default; ENABLE_DOCS=true enables /docs, /redoc and /openapi.json. |
| 7 | Validation | Zod schemas. | Pydantic models with strict mode and forbidden extra keys; Zod-style error issues are emitted for the audit log. |
| 8 | Routes | JSX test page; build-time manifest. | Plain HTML test page; manifest built at start-up; catch-all files [...slug].py supported. |

## 8. Business risks and limitations

- Template drift: once forked, a service no longer receives baseline fixes. Fixes found in one stack may not reach the other.
- Per-instance limits: a client multiplies its quota by the number of instances; relevant if limits are part of a service-level or pricing model.
- Key lifecycle is manual: keys are generated by a script and added to a JSON file; no rotation, expiry or revocation workflow.
- Production readiness is incomplete: no production key store, image built in local mode, secrets baked into the image.
- Dependencies are unpinned (>= ranges), so rebuilds can pull different versions; the generator warns about this.
- Two stacks to maintain: behaviour parity depends on discipline; the port already diverges in the fixes listed above.

## 9. Recommendations and roadmap

| Priority | Recommendation | Outcome |
|---|---|---|
| Now | Align the host allow-list with the tests (or make tests read it); update the stale manifest test | A green test suite from a fresh clone |
| Now | Implement the production key-store branch and let the container run the non-local path (HTTP behind a proxy, graceful drain, reload off) | Container behaves like a production service |
| Now | Stop baking secrets: mount .env, certificates and key store at run time, or use a secrets manager | Image can be shared and scanned safely |
| Next | Pin dependencies with a lock file; add CI running tests and the generator pre-flight | Reproducible builds |
| Next | Move limiter and nonce state to a shared store | Safe horizontal scaling |
| Later | Back-port the three fixes to the Node template and publish a shared changelog | Consistent behaviour across stacks |

## Part B

## Technical documentation

## 10. Architecture overview

FastAPI has no equivalent of Hono's "one chain around everything" model, so the port implements it explicitly. `PipelineMiddleware` is a pure ASGI middleware that wraps the entire FastAPI application (404 responses included) and runs the global middlewares as a nested "onion". The router response is captured and buffered so outer middlewares can inspect and modify it. Each middleware has the shape `async def mw(c, next)` `->` Response. Raising `HTTPException(status, message)` is converted into a `{"error": message}` response where it is raised, so outer middlewares (audit logger, circuit breaker) always see a response, never an exception.

```mermaid
flowchart TD
  C["API clients: apps, gateways"] --> E["Edge / proxy: nginx, Cloudflare"]
  E --> U["uvicorn (single process, proxy_headers off)"]
  U --> P["PipelineMiddleware: 20 global stages, response buffered"]
  P --> R["FastAPI router (404/405 -> plain 404)"]
  R --> Pub["Public routes"]
  R --> Pro["Protected routes: auth-failure limit + API key"]
  Pub --> M["Route middlewares (scopes, size, validation, signing...)"]
  Pro --> M
  M --> X["Route processor (business code)"]
```

Figure 1. Architecture. The proxy is optional; when present it must be listed as a trusted proxy for forwarding headers to be honoured.

#### Design principles visible in the code

- Convention over configuration: file path equals URL; a route file exports a `route` object of type RouteDefinition.
- Defence in depth: many small single-purpose middlewares.
- Configuration split: numbers and switches in .env; lists and patterns in data/*.txt.
- Storage abstractions: keys and lists are reached through provider functions.
- Behavioural parity with the Node template, including env-var names and error-code spellings.

## 11. Technology stack and layout

| Layer | Technology | Role |
|---|---|---|
| Language | Python 3 (image: 3.12 from Ubuntu 24.04) | Type hints, from __future__ import annotations |
| Framework | FastAPI >=0.115, Starlette | Router and ASGI plumbing; custom pipeline on top |
| Server | uvicorn[standard] >=0.30 | HTTPS in local mode; HTTP behind a proxy otherwise; proxy_headers off |
| Validation | Pydantic >=2.5 | Strict request-body schemas |
| Config | python-dotenv >=1.0 | Loads .env at import of the app package; variables already set win |
| HTTP client | httpx >=0.27 | Geo lookup in /whoami and test client |
| System | psutil >=5.9 | Server identity (host information) |
| Tests | pytest >=8 | Excluded from the Docker image |

```
backend-template-py/
  main.py entry: FastAPI app, middleware order, uvicorn server, graceful shutdown
  app/
    core/ pipeline.py, compose.py, context.py, http_exception.py, uri.py (the Hono-like runtime)
    middleware/ 31 modules (incl. ports of Hono built-ins: cors, secure_headers, request_id,
                             logger, ip_restriction, validator)
    routes/ endpoint files (file path = URL path)
    route_loader.py registers manifest entries with shared middlewares
    route_manifest.py discovers route files at start-up
    route_types.py RouteDefinition / RouteManifestEntry
    keystore/ provider selector + local JSON implementation
    data_provider/ list loading, hot reload, provider abstraction
    helpers/ hooks/ config/ client IP and identity, error handling, hooks, methods, Pydantic schemas
  data/ hot-reloaded text lists (policy) and mcp/tools.json
  scripts/ build_lists.py, generate_key.py, generate_dockerfile.py, postman-pre-request.js
  tests/ test_basic.py, test_advanced.py, test_users_and_protections.py, conftest.py
  Dockerfile, Dockerfile.dockerignore generated; start, start.txt, test.txt, gen_dockerfile.txt dev notes
  requirements.txt .env.example .routeignore pytest.ini
```

The application is about 8,500 lines of Python including tests (about 3,900 in the middleware package).

## 12. Request lifecycle and middleware pipeline

Global middlewares are listed in `main.py` (first is outermost). The graceful-shutdown stage is added only when `DEPLOY_ENV` is neither `local` nor cloudflare_workers.

| # | Middleware | Purpose and behaviour | Key settings |
|---|---|---|---|
| 1 | graceful_shutdown | After a stop signal, answers 503 to every path except /status while in-flight requests drain. | GRSD_WAIT_FOR_DRAIN_MS |
| 2 | request_id | Assigns a request ID for logs and responses. |  |
| 3 | logger | Console access log (uvicorn access log is off). |  |
| 4 | audit_logger | Structured audit event per request: outcome, duration, slow flag, header anomalies, error details. |  |
| 5 | overload_circuit_breaker | Global concurrency cap and failure tracking; CLOSED, OPEN (503), HALF_OPEN. 5xx count as failures, 4xx do not. | CB_* |
| 6 | ip_custom_limiter | Rejects IPs/CIDRs in the global deny list (hot-reloaded). | global-ip-deny.txt |
| 7 | host_validation | Allow-list for Host / authority; understands X-Forwarded-Host from trusted proxies. | MAX_HOST_LENGTH, host-allow-list.txt |
| 8 | content_type_limiter | Content-Type vs. body policy; unsupported types or body without type answer 415. | allowed-content-type.txt |
| 9 | concurrency_limiter | Caps simultaneous requests per client or IP. Runs before authentication, so it always keys on IP (documented quirk). | CO_MAX_ALLOWED |
| 10 | suspicious_request_detector | Scores scanner/malformed agents, SQL injection, XSS, command injection, path traversal, prototype pollution and suspicious paths; logs at the threshold, blocks only if enabled. | SRD_THRESHOLD, SRD_BLOCK_SUSPICIOUS_REQUESTS |
| 11 | duplicate_header_protection | Rejects repeated protected headers, with an allow-list of repeatable ones. | protected/allowed-headers.txt |
| 12 | secure_headers | Security response headers. |  |
| 13 | cors_settings | Reflects Origin unless blocked; credentials on. Methods and headers read once at start-up; blocked origins hot-reload. | blocked-origins.txt |
| 14 | url_length_limiter | Maximum URL length. | MAX_URL_LENGTH |
| 15 | header_size_limiter | Total header bytes, per-value bytes, header count. | DEFAULT_MAX_HEADER_* |
| 16 | pagination_limiter | Caps page, limit and offset; exposes pagination in the context. | PAGINATION_* |
| 17 | query_parameter_limiter | Caps parameter count and key/value/total length. | DEFAULT_MAX_* |
| 18 | rate_limiter | Fixed window per IP; 100 requests per minute by default. | maxRqPerMin |
| 19 | timeout_limiter | Request timeout (default 30 s) answered 408. | defaultTimeout |
| 20 | response_size_limiter | Buffers the response; refuses more than 10 MB by default. | maxResponseBytesBase |

Not enabled globally: CSRF protection (commented out in main.py) because it applies to browser and cookie-authenticated clients. Unknown routes and wrong methods are answered with a plain-text 404, as Hono does.

### Route-level stages

Public routes run only the global chain and their own middlewares. Protected routes get two shared middlewares prepended by the loader, then their own list.

| Stage | Middleware | Behaviour |
|---|---|---|
| Shared | auth_failure_limiter | Answers 429 if the IP has 10 recorded failures within 15 minutes. |
| Shared | api_key_auth | Reads X-Api-Key: Bearer <key>, hashes with SHA-256, looks up the key store, sets client = {id, scopes}. Missing or unknown key: 401 and a recorded failure. |
| Route | require_scope(...) | All listed scopes required, else 403. |
| Route | signed_request_protection | HMAC-SHA256 signature with replay protection (Section 13.3). |
| Route | per_key_rate_limiter(n) | n requests per minute per key. |
| Route | size_limiter / no_body_limiter /json_only_limiter | Body-size cap; reject any body; require JSON. |
| Route | z_validator | Pydantic validation; generic 400 to the caller, issue details in the audit log. |
| Route | ip_restriction | Per-route allow or deny list. |
| Route | timeout_limiter(s) | Route-specific timeout. |

## 13. Routing, authentication and authorisation

### 13.1 Routing

The manifest is built at start-up by walking `app/routes` (the Node template generates it at install and build time). Static routes register before dynamic ones. The loader imports each file by path (names like `[p1].py` are not importable), validates the method against data/cors/allow-methods.txt, skips duplicates and logs problems instead of aborting. GET routes also answer HEAD.

| File in app/routes | URL | Notes |
|---|---|---|
| status.py | /status | Public health endpoint. |
| echo.py | /echo | Protected; scope read:echo; no body or query parameters. |
| whoami.py | /whoami | Protected; server name, client ID, scopes, IP, user agent, geolocation (platform headers or an httpx call to a geo-IP service). |
| users.py | POST /users | Protected; IP allow-list, signed requests, per-key limiter, scope write:users, size limit, JSON only, Pydantic validation, 1 s timeout. |
| mcp/tools.py | /mcp/tools | Protected; serves data/mcp/tools.json. |
| test/slow.py, status.py, page.py | /test/... | Slow-request (shutdown test), status and plain-HTML page examples. |
| test/proute/[p1].py, [pa]/[pb].py | /test/proute/{p1}, {pa}/{pb} | Path-parameter examples. [...slug].py gives a catch-all {slug:path}. |

Rules: `index.py` and `route.py` represent their folder; names in `.routeignore` (schema, types, utils, helpers, tests) are skipped.

#### Anatomy of a route file

```
from app.route_types import RouteDefinition
from app.middleware.scopes import require_scope
from app.middleware.no_body_limiter import no_body_limiter

def processor(route, c): # may also be async
    client = c.get("client")
    return c.json({"status": "ok", "client": client["id"]})

route = RouteDefinition(
    route_type="protected", # "public" | "protected"
    method="get", # get | post | put | patch | delete | options
    middlewares=[no_body_limiter, require_scope("read:echo")],
    processor=processor,
)
```

### 13.2 API keys and scopes

- Generation: `python -m scripts.generate_key` creates `sk_live_` plus 48 hex characters (24 random bytes via secrets) and prints its SHA-256 hash.
- Storage: only the hash is stored. The local key store is a JSON file at `KEYSTORE_PATH` mapping hash to `{clientId`, scopes}, cached in memory.
- Transmission: `X-Api-Key: Bearer <raw_key>` (the Authorization header stays free for user tokens). Unlike the Node README, the Python docstrings state this correctly.
- Selector: `keystore_provider()` accepts `local` and `simprod` only; the production branch is commented out and any other value raises RuntimeError.
- Scopes: free-form strings; `require_scope("a", "b")` needs all of them (AND), otherwise 403.

```
# keystore.json
{ "<sha256-of-raw-key>": { "clientId": "partner-a", "scopes": ["read:echo", "mcp:read:tools"] } }

curl https://host:3000/echo -H "X-Api-Key: Bearer sk_live_..."
```

### 13.3 Signed requests (optional, per route)

```
canonical request = METHOD \n PATH \n TIMESTAMP \n NONCE \n SHA256(body)
headers: X-Signature-Timestamp (unix s) | X-Signature-Nonce (unique) | X-Signature (hex HMAC-SHA256)
```

- Requests older than 300 s or more than 30 s in the future are rejected; nonces up to 256 characters; process-local replay store with 60 s cleanup and a 1,000,000-entry cap (SIGNRQ_*).
- The secret comes from a `get_signing_secret(c, client_id)` callback. The example in `users.py` hard-codes a test secret and must be replaced.
- Must run after api_key_auth. Not suitable for several processes or replicas because nonce state is not shared.
- `scripts/postman-pre-request.js` signs Postman requests for testing.

### 13.4 Client IP resolution

If the TCP peer is not a trusted proxy its address is used and forwarding headers are ignored. If it is trusted, the X-Forwarded-For chain is walked from the nearest hop and the first untrusted address wins, then single-IP platform headers. The trusted lists (trusted-proxy-ip.txt, trusted-proxy-cidrs.txt) are empty by default; behind a load balancer they must be filled in or all clients share one rate-limit bucket. uvicorn's own proxy handling is disabled so it cannot overwrite the peer address.

## 14. Data-driven policy lists and configuration

`app/data_provider` loads each list from the backend named by `DATA_SOURCE` (currently only fs) into exported arrays and compiled patterns. A background task started in the app lifespan re-checks files every `DATA_RELOAD_INTERVAL` ms (default 1000) and reloads changes. `python -m scripts.build_lists` normalises, de-duplicates and sorts the files; the generator warns if lists are not normalised.

| List (under data/) | Used by | Default content |
|---|---|---|
| general/global-ip-deny.txt | ip_custom_limiter | empty |
| general/trusted-proxy-*.txt, single-ip-headers.txt | client IP resolver | empty; platform headers such as cf-connecting-ip |
| hostValidation/host-allow-list.txt | host_validation | one example LAN address (must be replaced) |
| cors/*.txt | CORS; allowed route methods | example blocked origins; six methods; authorization, content-type |
| contentType/allowed-content-type.txt | content_type_limiter | common JSON, text, form and binary types |
| duplicateHeaderProtection/*.txt, auditLogger/*.txt | header protection and audit logging | header name lists |
| suspiciousRequest/*.txt | suspicious_request_detector | eight pattern files (lower-cased on load) |
| mcp/tools.json | /mcp/tools | catalogue of the example endpoints |

All settings are in .env; variable names are identical to the Node template. The defaults that matter most:

| Variable | Default | Meaning |
|---|---|---|
| DEPLOY_ENV | local | local (HTTPS, reload, no drain), simprod and others (HTTP, drain), cloudflare_workers (no server) |
| DEV_PORT / PROD_PORT | 3000 / 443 | Listening port for local / other modes |
| KEYSTORE_PATH, DATA_SOURCE, DATA_RELOAD_INTERVAL | ./keystore.json, fs, 1000 ms | Key store file; list backend; hot-reload interval |
| maxRqPerMin / minuteInMs | 100 / 60000 | Per-IP rate limit and window |
| maxRqAuthFailures / rqFailuresInterval | 10 / 15 min | Failed-auth lockout |
| maxBytesBase / maxResponseBytesBase | 1024 | Limit = base x base (1 MB request in the example; response cap 10 MB) |
| defaultTimeout | 30 s | Global timeout |
| DEFAULT_MAX_HEADER_BYTES /_VALUE_BYTES / _COUNT | 16 KB / 8 KB / 50 | Header limits |
| DEFAULT_MAX_QUERY_PARAMETERS /_KEY / _VALUE / _QUERY_STRING_LENGTH | 20 / 50 / 500 / 4000 | Query limits |
| MAX_URL_LENGTH, MAX_HOST_LENGTH | 1024, 255 | URL and host length |
| PAGINATION_* | 100 / 50 / 10000 /1000000 | Max per page, default per page, max pages, max records |
| SRD_THRESHOLD, SRD_BLOCK_SUSPICIOUS_REQUESTS | 5, false | Detector threshold; blocking switch |
| CO_MAX_ALLOWED | 10 | Concurrent requests per client or IP |
| SIGNRQ_* | see 13.3 | Signed-request tuning and header names |
| CB_* | 20 / 30000 / 10000 / 1 | Circuit breaker threshold, window, open time, half-open probes |
| GRSD_WAIT_FOR_DRAIN_MS | 5000 | Drain wait in the middleware |
| ENABLE_DOCS | unset | true exposes /docs, /redoc, /openapi.json |
| RELOAD | unset (reload on) | Local mode only: set false to disable uvicorn auto-reload |

## 15. Operation: startup, shutdown and hooks

- Start-up: importing the `app` package loads .env; `create_app()` builds the pipeline, loads routes (public first, then protected), registers hooks. The lifespan starts list hot-reload and stops it on exit.
- Local mode: `uvicorn.run("main:app")` with key.pem/cert.pem and auto-reload (unless RELOAD=false). No graceful drain.
- Other modes: plain HTTP on `PROD_PORT` with a GracefulServer: on SIGINT/SIGTERM it starts draining, waits up to 30 s for in-flight requests, then stops uvicorn (timeout_graceful_shutdown=35). To test: `DEPLOY_ENV=simprod PROD_PORT=80 python` main.py, call `/test/slow` and stop the server; the request should finish with 200.
- Hooks: functions registered on proxied globals trigger after-call callbacks (example hook on logEvent), the extension point for sending audit events elsewhere.

## 16. Logging, auditing and error handling

- Audit events contain server name and IPs, timestamp, request ID, method, path, status, duration, client ID, IP, user agent, selected headers, header anomalies (unexpected, suspicious, oversized, invalid, conflicting, duplicate, volume, method override), outcome, slow flag and structured error. They go to the console.
- Errors: `HTTPException` returns `{"error"`: message}; unexpected errors return a generic 500. Validation failures return a generic 400 while issue details (Zod-style code, path, message) go to the audit event.
- Error codes match the Node template, including its spellings (for example RATE_LIMIT_EXEEDED, SCOPE_NOT_ENOUFH), so log consumers work for both stacks.
- Principle: callers see minimal information; operators see full detail.

## 17. Build, run and the Dockerfile generator

```
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env # edit
python -m scripts.build_lists # normalise data/**/*.txt
python -m scripts.generate_key # add the hash to keystore.json
python main.py # https://localhost:3000 (needs key.pem + cert.pem)
pytest # 49 tests, real uvicorn servers
```

### 17.1 Dockerfile generator

`python -m scripts.generate_dockerfile` reads the configuration as it is when the script runs and writes `Dockerfile` and Dockerfile.dockerignore. It assumes the server is production-ready at that moment, so it prepares nothing and changes no setting; the image mirrors the configuration, including `DEPLOY_ENV=local` (HTTPS with baked certificates). Options: --output, --env-file, `--base-image` (must be Ubuntu), `--external-keystore` (do not bake the key store; mount it at KEYSTORE_PATH).

| Pre-flight check (fails before building) | Why |
|---|---|
| Env file exists and lies inside the project; DEPLOY_ENV and DATA_SOURCE set; port valid | The server refuses to start without them |
| DEPLOY_ENV is not cloudflare_workers | No server would run in the container |
| Local mode: key.pem and cert.pem present | HTTPS needs them |
| Key store probe: selector accepts DEPLOY_ENV; key store file exists and parses | Otherwise the first authenticated request would crash |
| Known data backend; every list loaded at start-up exists | Start-up would fail |
| requirements.txt present with runtime dependencies (dev tools such as pytest excluded) | Image must install what it runs |
| Warnings only: lists not normalised, requirements not pinned, non-fs data source | Quality hints |

| Image stage | Content |
|---|---|
| builder | Ubuntu 24.04, python3 and venv; installs runtime requirements into /opt/venv (captured from requirements.txt at generation time) |
| runtime | Ubuntu 24.04 with python3 only; non-root user (uid 10001, no shell); copies venv, main.py, app, data, .routeignore; copies .env, key.pem, cert.pem, keystore.json with mode 0640 (root:app) |
| Settings | ENV bakes DEPLOY_ENV, DATA_SOURCE, port and KEYSTORE_PATH so they win over the baked .env; PYTHONUNBUFFERED on |
| Smoke test | Build-time Python script imports main and fails the build on route-loading errors |
| Health check | Python stdlib script requests /status over HTTPS with the first allowed Host from the allow-list, every 30 s |
| Runtime | STOPSIGNAL SIGTERM; exec-form python main.py as PID 1; the build comment recommends --read-only --tmpfs /tmp --cap-drop ALL at run time |

Allow-list build context: `Dockerfile.dockerignore` starts with `*` and re-includes only the files above, so nothing unexpected enters the image.

## 18. Verification: test suite results

The bundled suite has 49 tests (basic 14, advanced 17, users and protections 18). Fixtures start real uvicorn processes in a temporary directory with a copy of data/, `DEPLOY_ENV=simprod` and 127.0.0.1 trusted as a proxy so tests can present any client IP. Dependencies were installed from `requirements.txt` on Python 3.12.3 and the tests were run on the repository as cloned and again after changing one data file.

| Run | Result | Explanation |
|---|---|---|
| As cloned | 10 passed, 39 failed | Tests send Host 192.168.1.134; the committed host allow-list holds 192.168.1.137, so host validation answers 403 to almost everything. |
| Allow-list set to 192.168.1.134 (copy of the repo) | 48 passed, 1 failed | Only test_route_manifest fails: its expected route list predates the /mcp/tools route. |

Conclusion: the code behaves as documented for authentication, scopes, signatures and replay rejection, validation, size and header limits, rate and auth-failure limits, IP trust logic, audit logging and graceful shutdown. The two defects are in test data, not in the server.

## 19. Security model, findings and fixes

### 19.1 Security model

| Threat | Control | Residual consideration |
|---|---|---|
| Credential guessing | High-entropy keys, hash-only storage, per-IP lockout (10 per 15 min) | In memory, per process; shared NATs share a counter |
| Privilege escalation | Scopes per route, AND semantics | Typos fail closed (403) |
| Flooding and slow clients | Rate, concurrency, timeout, header and URL limits, circuit breaker | Network-layer attacks need a WAF or CDN |
| Injection and scanning | Pattern scoring, Pydantic validation | Log-only by default; heuristic, not a substitute for safe coding |
| Header smuggling | Duplicate-header protection, anomaly detection, host validation | Allow-lists must match real hostnames |
| Replay and tampering | HMAC signatures, nonces, time window | Single-process nonce store |
| IP spoofing | Forwarding headers trusted only from configured proxies; uvicorn proxy rewriting disabled | Proxy lists empty by default |
| Large payloads | Request, response, query and pagination caps | Pipeline buffers whole responses in memory; no streaming |

### 19.2 Findings

| # | Finding | Evidence | Sev. | Recommendation |
|---|---|---|---|---|
| 1 | Test suite fails from a fresh clone | 39 of 49 tests fail (403) because the host allow-list (192.168.1.137) differs from the test Host header (192.168.1.134); test_route_manifest is stale (Section 18). | Medium | Make tests write their own allow-list into the temporary data copy; update the manifest expectation; run tests in CI. |
| 2 | Container runs in local mode | The key store accepts only local and simprod, so the generator bakes DEPLOY_ENV=local. In that mode main.py starts uvicorn with auto-reload unless RELOAD=false and does not install the graceful drain. | High | Implement the production key store, then bake a production-style value; at minimum set RELOAD=false and test SIGTERM behaviour in the container. |
| 3 | Secrets baked into the image | .env, key.pem, cert.pem and keystore.json are copied into the image (mode 0640, readable by the app group). Only the key store has an opt-out (--external-keystore). | High | Mount secrets at run time or use a secrets manager; add equivalent opt-outs for .env and certificates; use a CA-issued certificate or terminate TLS upstream. |
| 4 | Per-process state limits scale-out | Rate limits, auth-failure counters, concurrency, circuit breaker and signature nonces are in memory (README note 10). | High | Shared store (for example Redis) behind the existing functions, or enforce limits at the gateway. Do not use several uvicorn workers. |
| 5 | CORS is blocklist-based with credentials | Any Origin not in blocked-origins.txt is reflected with credentials. Allow-headers list lacks x-api-key and signature headers. | Medium | Use an allow-list of known origins; add the needed headers if browsers call the API. |
| 6 | Example values must not reach production | Hard-coded signing secret for testClient and a LAN allow-list in users.py; example host and blocked origins in data/. | Medium | Remove or gate examples; fail start-up in production if example values remain. |
| 7 | Unpinned dependencies | requirements.txt uses >= ranges; the generator warns. | Medium | Pin with a lock file or constraints; rebuild on a schedule. |
| 8 | Interpreter mismatch and stray notes | The start script targets a Homebrew Python 3.15 while the image uses Ubuntu 3.12; start.txt, test.txt and gen_dockerfile.txt are personal dev notes (one contains a local absolute path). | Low | Declare a supported Python version, test against it in CI, move or remove the notes. |
| 9 | Suspicious-request blocking off | SRD_BLOCK_SUSPICIOUS_REQUEST S=false by default. | Low | Run log-only, review false positives, then enable. |
| 10 | Third-party geo lookup in /whoami | Calls a geo-IP service for client IPs when no platform headers exist. | Low | Cache or disable in production; consider data-protection implications. |

Strengths worth keeping: tests against real processes, generator pre-flight with a build-time smoke test, explicit documentation of every behavioural change, safe peer-address handling, and non-root, minimal-package images.

## 20. Extending the template

### 20.1 Add an endpoint

- Create `app/routes/orders/[id].py` with a `route` object (Section 13.1); choose public or protected, add `require_scope` and, for writes, size, JSON-only, validation and optionally signing.
- Restart. The route appears in the log as `[routeLoader] [protected] GET` /orders/{id}.
- Add it to `data/mcp/tools.json` if an MCP gateway should discover it; issue a key with the new scope.
- Add tests next to the existing ones (they run against a real server).

### 20.2 Production key store

Create `app/keystore/production/keystore.py` exposing `async get_api_key(key_hash)` returning an object with `clientId` and scopes, and uncomment the production branch in provider.py. Keep the lookup indexed by hash and add revocation and expiry fields as needed. Then regenerate the Docker image with a production-style DEPLOY_ENV.

### 20.3 Other extension points

- Data backend: follow app/data_provider/readme.md: new folder with mem-list and sorted-list providers, then register in provider.py, `provider_data.py` and data.py.
- Shared limiter state: replace the module-level dictionaries in the rate, auth-failure, concurrency and signature modules with a shared store behind the same functions.
- Event shipping: register a hook on `logEvent` to forward audit events to a SIEM or queue.

## 21. Operations checklist

| Before go-live | Done when |
|---|---|
| TLS terminates at a proxy (or a CA certificate is used); direct port not exposed | External HTTPS works |
| Trusted proxy IPs and CIDRs filled in | Logged IP equals the real client IP |
| Host allow-list holds only real hostnames | Unknown Host is rejected |
| Production key store implemented; local JSON not used | Keys can be created, revoked, audited |
| Secrets supplied at run time, not in the image | Image scan finds no .env, keys or certificates |
| Container not in auto-reload mode; SIGTERM drain verified | In-flight request completes during stop |
| Examples removed (test secret, LAN allow-list, /test routes) | No testClient secret in the deployed build |
| Dependencies pinned; tests green in CI | Reproducible build |
| Audit log shipped to central logging | Search by request ID works |

## Appendix A. Glossary

| Term | Meaning |
|---|---|
| ASGI | Python standard interface between async web servers (uvicorn) and applications (FastAPI). |
| Middleware | A function that runs around a route handler and can reject, modify or log the request. |
| Scope | A named permission attached to an API key, for example write:users. |
| HMAC / nonce | Shared-secret signature, and a use-once value that stops a captured request from being replayed. |
| Circuit breaker | Temporarily refuses traffic after too many failures, then probes recovery. |
| simprod | Mode that runs with production-like behaviour (HTTP, drain) on a developer machine. |
| MCP | Model Context Protocol; /mcp/tools publishes a tool catalogue an MCP gateway can read. |

## Appendix B. Method and limits of this review

The review covers the repository contents: entry point, pipeline and routing code, key store, data provider, scripts, tests, Dockerfile and its generator, and the headers and logic of the middleware modules including all sample routes. The largest middleware modules were reviewed through documentation comments, options and key code paths rather than line by line. The test suite was executed on Python 3.12.3; the Docker image was not built, no dependency audit was run, and no load or penetration testing was done. Findings should be confirmed in your environment before acting on them.
