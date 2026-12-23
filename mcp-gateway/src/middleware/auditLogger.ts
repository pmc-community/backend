import { AsyncLocalStorage } from 'node:async_hooks';
import type { Context, MiddlewareHandler } from 'hono';
import type { ServerIdentity } from '../helpers/utilities';
import { HTTPException } from 'hono/http-exception';

import { getClientIP } from '../helpers/utilities';
import { logEvent } from '../helpers/serverLog';

import type {
    HeaderAnomaly,
    AuditLogEvent,
    HeaderAnomalyOptions,
    AuditError,
    McpAuditCall,
    McpAuditHttp,
    McpAuditInfo,
    McpAuditState,
} from '../types/types';

import { loadDataProviders } from '../data.provider/provider';
const [memModule, sortedModule] = await loadDataProviders(process.env.DATA_SOURCE ?? 'undefined');
import * as data from '../data.provider/data';

// Re-exported so existing imports of AuditError from this file keep working
export type { AuditError };

// ------------------------------------------------------------
// Context variables
// ------------------------------------------------------------

export type AuditLoggerVariables = {
    requestId: string;
    auditError?: AuditError;
    auditMcp?: McpAuditState;
};

// ------------------------------------------------------------
// Per-request context (AsyncLocalStorage)
//
// MCP servers are usually created once per session, so tool handlers
// often close over the Context of an OLD request (e.g. `initialize`).
// Calling setAuditMcpRoute() with that stale Context writes to a
// request nobody is logging. getAuditContext() always returns the
// Context of the request that is currently being processed.
// ------------------------------------------------------------

const auditStorage = new AsyncLocalStorage<Context>();

/** Context of the request currently being audited (undefined outside a request). */
export function getAuditContext(): Context | undefined {
    return auditStorage.getStore();
}

// ------------------------------------------------------------
// Private HTTPException cause
// ------------------------------------------------------------

interface AuditExceptionCause {
    name?: unknown;
    message?: unknown;
    code?: unknown;
    stack?: unknown;
}

function isAuditExceptionCause(value: unknown): value is AuditExceptionCause {
    return (
        typeof value === 'object' &&
        value !== null &&
        ('name' in value || 'message' in value || 'code' in value || 'stack' in value)
    );
}

// ------------------------------------------------------------
// Options
// ------------------------------------------------------------

/** Declared upstream route of an MCP tool (e.g. provided by ToolRegistry.describe). */
export type ToolRouteResolver = (
    toolName: string,
) => { method: string; path: string } | undefined;

export interface AuditLoggerOptions {
    serverIdentity?: ServerIdentity;
    authMethod?: string;
    logSuccess?: boolean;
    logFailures?: boolean;
    slowRequestMs?: number;
    logHeaders?: string[];
    includeStack?: boolean;
    logger?: (event: AuditLogEvent) => void;

    // Header anomaly detection
    detectHeaderAnomalies?: boolean;
    maxHeaderValueLength?: number;
    maxTotalHeaderBytes?: number;
    expectedHeaders?: string[];
    suspiciousHeaders?: string[];

    // MCP capture
    captureMcp?: boolean;        // default true
    logMcpArguments?: boolean;   // default false (PII/secrets risk). Also enables http.resolvedPath and http.url
    maxMcpBodyBytes?: number;    // default 1 MB

    /**
     * Resolves a tools/call name to the upstream route it maps to. Used as a fallback
     * when no route was reported during the request, so every tools/call that maps to
     * an upstream API gets `http: [{ method, route }]`.
     */
    resolveTool?: ToolRouteResolver;

    /**
     * tools/call names that run code and fan out to several upstream API calls
     * (code mode). Routes reported under the inner tool names are attached to
     * these calls as `http: [...]`. Default: ['execute'].
     */
    codeModeTools?: string[];
}

// ------------------------------------------------------------
// Defaults
// ------------------------------------------------------------

const DEFAULT_SLOW_REQUEST_MS = parseInt(process.env.DEFAULT_SLOW_RESPONSE ?? '1000', 10);
const DEFAULT_INCLUDE_STACK = process.env.NODE_ENV !== 'production';
const DEFAULT_LOG_HEADERS = data.DEFAULT_LOG_HEADERS;

// NOT a strict allow-list. "Unexpected" means the header is outside
// the normal API header vocabulary and is treated as LOW severity.
const DEFAULT_EXPECTED_HEADERS = data.DEFAULT_EXPECTED_HEADERS;

// Headers that deserve special attention
const DEFAULT_SUSPICIOUS_HEADERS = data.DEFAULT_SUSPICIOUS_HEADERS;

// Tools whose single JSON-RPC call fans out to several upstream API calls
const DEFAULT_CODE_MODE_TOOLS = ['execute'];

// ------------------------------------------------------------
// Set structured audit error
// ------------------------------------------------------------

export function setAuditError(
    c: Context,
    error: {
        name?: string;
        message: string;
        code?: string;
        status?: number;
        stack?: string;
    },
): void {
    c.set('auditError', {
        name: sanitizeErrorName(error.name ?? 'Error'),
        message: sanitizeErrorMessage(error.message),
        ...(error.code ? { code: sanitizeErrorCode(error.code) } : {}),
        status: error.status ?? 500,
        ...(error.stack ? { stack: sanitizeStack(error.stack) } : {}),
    } satisfies AuditError);
}

// ------------------------------------------------------------
// Convenience helper for Error instances
// ------------------------------------------------------------

export function setAuditErrorFromException(
    c: Context,
    error: unknown,
    options: { code?: string; status?: number; name?: string } = {},
): void {
    if (error instanceof HTTPException) {
        setAuditError(c, {
            name: options.name ?? 'HTTPException',
            message: error.message || getHttpStatusDescription(error.status),
            code: options.code,
            status: options.status ?? error.status,
            stack: error.stack,
        });
        return;
    }

    if (error instanceof Error) {
        setAuditError(c, {
            name: options.name ?? error.name,
            message: error.message || 'An error occurred',
            code: options.code,
            status: options.status ?? 500,
            stack: error.stack,
        });
        return;
    }

    setAuditError(c, {
        name: options.name ?? 'UnknownError',
        message: 'An unknown error was thrown',
        code: options.code,
        status: options.status ?? 500,
    });
}

// ------------------------------------------------------------
// MCP capture
// ------------------------------------------------------------

const SENSITIVE_KEY = /pass(word)?|secret|token|authorization|api[-_]?key|cookie|credential/i;
const MAX_ARG_LOG_CHARS = 2000;
const MAX_MCP_ROUTES = 50;

function redactArguments(value: unknown, depth = 0): unknown {
    if (depth > 5) return '[depth-limit]';

    if (Array.isArray(value)) {
        return value.slice(0, 20).map((v) => redactArguments(v, depth + 1));
    }

    if (value !== null && typeof value === 'object') {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value).slice(0, 50)) {
            out[k] = SENSITIVE_KEY.test(k) ? '[REDACTED]' : redactArguments(v, depth + 1);
        }
        return out;
    }

    if (typeof value === 'string' && value.length > 200) {
        return value.slice(0, 200) + '…';
    }

    return value;
}

// Redacts values of sensitive query parameters in a resolved path (/a/b?token=x -> /a/b?token=[REDACTED]).
// Path segments (/users/123) cannot be redacted by key, which is why resolvedPath is only
// logged when logMcpArguments is enabled.
function redactResolvedPath(rawPath: string): string {
    const q = rawPath.indexOf('?');
    if (q === -1) return rawPath;

    const pathname = rawPath.slice(0, q);
    const query = rawPath
        .slice(q + 1)
        .split('&')
        .map((pair) => {
            const eq = pair.indexOf('=');
            const key = eq === -1 ? pair : pair.slice(0, eq);

            let decodedKey = key;
            try {
                decodedKey = decodeURIComponent(key);
            } catch {
                // keep the raw key
            }

            return SENSITIVE_KEY.test(decodedKey) ? `${key}=[REDACTED]` : pair;
        })
        .join('&');

    return `${pathname}?${query}`;
}

// Full URL for the log: origin + path + query, with
//   - credentials (user:pass@) removed,
//   - the #fragment removed,
//   - sensitive query values redacted.
// Returns undefined for anything that is not a parseable absolute URL.
function redactUrl(raw: string): string | undefined {
    try {
        const u = new URL(raw);
        // `origin` never contains credentials
        return `${u.origin}${redactResolvedPath(u.pathname + u.search)}`;
    } catch {
        return undefined;
    }
}

// Reads the (cloned) request body with a hard byte cap. Does NOT depend on
// the content-length header, so chunked / proxied requests are captured too.
// Returns null if the body is empty, unreadable or larger than maxBytes.
async function readBoundedText(req: Request, maxBytes: number): Promise<string | null> {
    // clone() so the MCP transport can still read the body afterwards
    const reader = req.clone().body?.getReader();
    if (!reader) return null;

    const chunks: Uint8Array[] = [];
    let total = 0;

    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;

            total += value.byteLength;
            if (total > maxBytes) {
                await reader.cancel().catch(() => {});
                return null;
            }
            chunks.push(value);
        }
    } catch {
        return null;
    }

    if (total === 0) return null;

    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
    }

    return new TextDecoder().decode(merged);
}

async function extractMcpInfo(
    c: Context,
    opts: { maxBytes: number; logArguments: boolean },
): Promise<McpAuditInfo | null> {
    if (c.req.method !== 'POST') return null;

    const contentType = c.req.header('content-type') ?? '';
    if (!contentType.includes('application/json')) return null;

    // If the client declares a size, reject oversized bodies without reading.
    // A missing header is fine: readBoundedText enforces the cap while reading.
    const declared = Number(c.req.header('content-length'));
    if (Number.isFinite(declared) && declared > opts.maxBytes) return null;

    try {
        const text = await readBoundedText(c.req.raw, opts.maxBytes);
        if (text === null) return null;

        const body: unknown = JSON.parse(text);
        const messages = Array.isArray(body) ? body : [body];
        const calls: McpAuditCall[] = [];

        for (const msg of messages) {
            if (typeof msg !== 'object' || msg === null) continue;

            const m = msg as {
                id?: string | number | null;
                method?: unknown;
                params?: Record<string, unknown>;
            };
            if (typeof m.method !== 'string') continue;

            const params = m.params ?? {};
            const call: McpAuditCall = {
                rpcMethod: sanitizeHeaderValue(m.method).slice(0, 100),
                rpcId: m.id ?? null,
            };

            if (m.method === 'tools/call' && typeof params.name === 'string') {
                call.tool = sanitizeHeaderValue(params.name).slice(0, 200);
            } else if (m.method === 'prompts/get' && typeof params.name === 'string') {
                call.prompt = sanitizeHeaderValue(params.name).slice(0, 200);
            } else if (m.method === 'resources/read' && typeof params.uri === 'string') {
                call.resource = sanitizeHeaderValue(params.uri).slice(0, 500);
            }

            const args = params.arguments;
            if (args !== null && typeof args === 'object') {
                call.argumentKeys = Object.keys(args).slice(0, 50);

                if (opts.logArguments) {
                    const redacted = redactArguments(args);
                    const json = JSON.stringify(redacted);

                    // Small payloads are logged as a real object (queryable in a log aggregator).
                    // Oversized ones fall back to a flagged string preview.
                    call.arguments =
                        json.length <= MAX_ARG_LOG_CHARS
                            ? redacted
                            : { _truncated: true, preview: json.slice(0, MAX_ARG_LOG_CHARS) };
                }
            }

            calls.push(call);
        }

        return calls.length ? { calls } : null;
    } catch {
        return null; // invalid JSON: the MCP handler returns its own error
    }
}

// ------------------------------------------------------------
// Mutable per-request MCP state
//
// The state object is created ONCE, before next(), and only ever mutated
// afterwards. The middleware reads the same object when it logs, so a write
// can never be lost by another write overwriting the context variable.
// ------------------------------------------------------------

function getOrCreateMcpState(c: Context): McpAuditState {
    let state = c.get('auditMcp') as McpAuditState | undefined;
    if (!state) {
        state = { routes: [] };
        c.set('auditMcp', state);
    }
    state.routes ??= [];
    return state;
}

// Called by the gateway router once it resolves tool -> upstream server
export function setAuditMcpUpstream(c: Context, upstream: string): void {
    const state = getOrCreateMcpState(c);
    state.upstream = sanitizeHeaderValue(upstream).slice(0, 200);
}

// ------------------------------------------------------------
// Route reporting
// ------------------------------------------------------------

export interface AuditRouteInput {
    /**
     * Name of the tool that made the upstream call. In code mode this is the INNER tool
     * (e.g. node-api-server__node_test_route_2_param), not the JSON-RPC tool (`execute`).
     */
    tool: string;
    method: string;
    path: string;          // route template, e.g. /test/route/1/:param1
    resolvedPath?: string; // actual path incl. params/query; only logged when logMcpArguments is on
    url?: string;          // full upstream request URL; only logged when logMcpArguments is on
    status?: number;
    requestId?: string;         // upstream X-Request-Id response header
    responseTimeStamp?: string; // upstream Date response header (raw value)
    rpcId?: string | number;    // JSON-RPC id of the call this route belongs to (set by setAuditMcpRouteByRpc)
}

// Called by the gateway router for each real API call it makes.
// `tool` is the name of the tool that made the call. It is used to match route -> call;
// when it matches no JSON-RPC call (code mode), the route is attached to the code-mode call.
//
// Pass the CURRENT request's context: use getAuditContext() inside tool
// handlers, not a `c` captured when the MCP server/session was created.
export function setAuditMcpRoute(c: Context, route: AuditRouteInput): void {
    const state = getOrCreateMcpState(c);
    const routes = state.routes!;
    if (routes.length >= MAX_MCP_ROUTES) return;

    routes.push(buildRoute(route));
}

// Converts an HTTP date (e.g. "Thu, 10 Dec 2026 09:27:38 GMT") to ISO 8601.
// Unparseable values are kept (sanitized) so they stay visible in the log.
function toIsoTimestamp(value: string): string {
    const ms = Date.parse(value);
    return Number.isNaN(ms)
        ? sanitizeHeaderValue(value).slice(0, 100)
        : new Date(ms).toISOString();
}

function buildRoute(route: AuditRouteInput) {
    const url = route.url ? redactUrl(route.url) : undefined;

    return {
        tool: sanitizeHeaderValue(route.tool).slice(0, 200),
        method: sanitizeHeaderValue(route.method).toUpperCase().slice(0, 10),
        path: sanitizeHeaderValue(route.path).slice(0, 500),
        ...(route.resolvedPath
            ? { resolvedPath: sanitizeHeaderValue(redactResolvedPath(route.resolvedPath)).slice(0, 500) }
            : {}),
        ...(url ? { url: sanitizeHeaderValue(url).slice(0, 1000) } : {}),
        ...(route.status !== undefined ? { status: route.status } : {}),
        ...(route.requestId
            ? { requestId: sanitizeHeaderValue(route.requestId).slice(0, 200) }
            : {}),
        ...(route.responseTimeStamp
            ? { responseTimeStamp: toIsoTimestamp(route.responseTimeStamp) }
            : {}),
        ...(route.rpcId !== undefined ? { rpcId: route.rpcId } : {}),
    };
}

type BuiltRoute = ReturnType<typeof buildRoute>;

// ------------------------------------------------------------
// Context-free route reporting (keyed by MCP session + JSON-RPC id)
//
// Use this inside MCP tool handlers when you cannot get hold of the current
// request's Context: pass the handler's `extra` argument (it carries
// `sessionId` and `requestId`, the JSON-RPC id). The middleware matches it
// to the logged call by (mcp-session-id header, rpcId) when it writes the event.
//
// Only reliable with STATEFUL sessions. Without a session id, (sessionId, rpcId) is not
// unique across clients (two clients can both send id 19), so in that case the route is
// reported on the current request's Context instead (see below).
// ------------------------------------------------------------

const pendingByRpc = new Map<string, { route: BuiltRoute; expires: number }[]>();

const PENDING_TTL_MS = (() => {
    const ms = parseInt(process.env.PENDING_TTL_MS ?? '60000', 10);
    return Number.isFinite(ms) && ms > 0 ? ms : 60_000;
})();

const rpcKey = (sessionId: string | undefined, rpcId: string | number): string =>
    `${sessionId ?? ''}|${rpcId}`;

export function setAuditMcpRouteByRpc(
    extra: { sessionId?: string; requestId: string | number },
    route: AuditRouteInput,
): void {
    const withRpc: AuditRouteInput = { ...route, rpcId: extra.requestId };

    // Stateless transport: no session id, so the pending map cannot tell clients apart.
    // The AsyncLocalStorage context is always the right request. Without it, drop the
    // route rather than risk attaching it to another client's call.
    if (!extra.sessionId) {
        const c = getAuditContext();
        if (c) setAuditMcpRoute(c, withRpc);
        return;
    }

    const key = rpcKey(extra.sessionId, extra.requestId);
    const list = pendingByRpc.get(key) ?? [];

    if (list.length < MAX_MCP_ROUTES) {
        list.push({ route: buildRoute(withRpc), expires: Date.now() + PENDING_TTL_MS });
    }
    pendingByRpc.set(key, list);

    // Opportunistic cleanup of entries whose request never got logged
    if (pendingByRpc.size > 1000) {
        const now = Date.now();
        for (const [k, v] of pendingByRpc) {
            if (v.every((e) => e.expires < now)) pendingByRpc.delete(k);
        }
    }
}

// Convenience for tool handlers that have no Context at hand.
// Returns false (and logs nothing) when called outside an audited request.
export function setAuditMcpRouteForCurrentRequest(route: AuditRouteInput): boolean {
    const c = getAuditContext();
    if (!c) return false;
    setAuditMcpRoute(c, route);
    return true;
}

function toHttpEntry(r: BuiltRoute, includeResolvedPath: boolean, callTool?: string): McpAuditHttp {
    return {
        // only set when it differs from the JSON-RPC tool (code mode)
        ...(r.tool !== callTool ? { tool: r.tool } : {}),
        method: r.method,
        route: r.path,
        ...(includeResolvedPath && r.url ? { url: r.url } : {}),
        ...(includeResolvedPath && r.resolvedPath ? { resolvedPath: r.resolvedPath } : {}),
        ...(r.status !== undefined ? { status: r.status } : {}),
        ...(r.requestId ? { requestId: r.requestId } : {}),
        ...(r.responseTimeStamp ? { responseTimeStamp: r.responseTimeStamp } : {}),
    };
}

// Attaches route information to the parsed JSON-RPC calls as `http: [{ method, route, ... }]`.
//
// Matching order for reported routes:
//   1. by JSON-RPC id (route carries an rpcId)
//   2. by tool name: direct tools, one route per call, consumed in order
//   3. fan-out: remaining routes go to the code-mode call (e.g. `execute`),
//      or to the only tools/call in the request
//
// Calls that got no reported route fall back to the route declared for the tool (resolveTool).
// Reported routes that match no call are kept as `unmatchedRoutes`
// so they are visible in the log instead of silently disappearing.
function mergeMcpRoutes(
    mcp: McpAuditInfo | null,
    routed: McpAuditState | undefined,
    includeResolvedPath: boolean,
    resolveTool?: ToolRouteResolver,
    codeModeTools: ReadonlySet<string> = new Set(),
): McpAuditInfo | null {
    let pending = [...(routed?.routes ?? [])] as BuiltRoute[];

    if (!mcp && pending.length === 0 && !routed?.upstream) return null;

    // Remember the order the routes were reported in, so `http` stays chronological
    // no matter which matching step attached them.
    const reportedOrder = new Map<BuiltRoute, number>(pending.map((r, i) => [r, i]));

    const calls = mcp?.calls ?? [];
    const attached = new Map<McpAuditCall, BuiltRoute[]>();
    const attach = (call: McpAuditCall, r: BuiltRoute): void => {
        const list = attached.get(call);
        if (list) list.push(r);
        else attached.set(call, [r]);
    };

    // 1. Explicit JSON-RPC id (setAuditMcpRouteByRpc)
    pending = pending.filter((r) => {
        if (r.rpcId === undefined) return true;
        const call = calls.find((c) => c.rpcId !== null && String(c.rpcId) === String(r.rpcId));
        if (!call) return true;
        attach(call, r);
        return false;
    });

    // 2. Same tool name: direct (non code-mode) tools. One route per call, consumed in order,
    //    so the same tool called twice in a batch maps correctly.
    for (const call of calls) {
        if (!call.tool || attached.has(call)) continue;
        const i = pending.findIndex((r) => r.tool === call.tool);
        if (i !== -1) attach(call, pending.splice(i, 1)[0]!);
    }

    // 3. Fan-out: code-mode tools (execute) call several upstream tools under one JSON-RPC call.
    if (pending.length) {
        const toolCalls = calls.filter((c) => c.rpcMethod === 'tools/call');
        const codeCalls = toolCalls.filter((c) => c.tool && codeModeTools.has(c.tool));
        const target =
            codeCalls.length === 1 ? codeCalls[0]
            : toolCalls.length === 1 ? toolCalls[0]
            : undefined;

        if (target) {
            for (const r of pending) attach(target, r);
            pending = [];
        }
    }

    const mergedCalls = calls.map((call): McpAuditCall => {
        const list = attached.get(call);
        if (list?.length) {
            const ordered = [...list].sort(
                (a, b) => (reportedOrder.get(a) ?? 0) - (reportedOrder.get(b) ?? 0),
            );
            return { ...call, http: ordered.map((r) => toHttpEntry(r, includeResolvedPath, call.tool)) };
        }

        // Fallback: route declared for this tool (template only, no url / resolvedPath)
        if (call.tool && call.rpcMethod === 'tools/call' && resolveTool) {
            let declared: ReturnType<ToolRouteResolver>;
            try {
                declared = resolveTool(call.tool);
            } catch {
                declared = undefined; // a resolver failure must never break logging
            }
            if (declared) {
                return {
                    ...call,
                    http: [
                        {
                            method: sanitizeHeaderValue(declared.method).toUpperCase().slice(0, 10),
                            route: sanitizeHeaderValue(declared.path).slice(0, 500),
                        },
                    ],
                };
            }
        }

        return call;
    });

    return {
        calls: mergedCalls,
        ...(routed?.upstream ? { upstream: routed.upstream } : {}),
        ...(pending.length
            ? {
                  unmatchedRoutes: pending.map((r) => ({
                      tool: r.tool,
                      method: r.method,
                      path: r.path,
                      ...(r.rpcId !== undefined ? { rpcId: r.rpcId } : {}),
                      ...(includeResolvedPath && r.url ? { url: r.url } : {}),
                      ...(includeResolvedPath && r.resolvedPath ? { resolvedPath: r.resolvedPath } : {}),
                      ...(r.status !== undefined ? { status: r.status } : {}),
                      ...(r.requestId ? { requestId: r.requestId } : {}),
                      ...(r.responseTimeStamp ? { responseTimeStamp: r.responseTimeStamp } : {}),
                  })),
              }
            : {}),
    };
}

// ------------------------------------------------------------
// Audit logger middleware
// ------------------------------------------------------------

export function auditLogger(
    options: AuditLoggerOptions = {},
): MiddlewareHandler<{ Variables: AuditLoggerVariables }> {
    const logSuccess = options.logSuccess ?? true;
    const logFailures = options.logFailures ?? true;
    const slowRequestMs = options.slowRequestMs ?? DEFAULT_SLOW_REQUEST_MS;
    const includeStack = options.includeStack ?? DEFAULT_INCLUDE_STACK;
    const detectHeaderAnomalies = options.detectHeaderAnomalies ?? true;
    const maxHeaderValueLength = options.maxHeaderValueLength ?? 8192;
    const maxTotalHeaderBytes = options.maxTotalHeaderBytes ?? 32768;

    const captureMcp = options.captureMcp ?? true;
    const logMcpArguments = options.logMcpArguments ?? false;
    const maxMcpBodyBytes = options.maxMcpBodyBytes ?? 1024 * 1024;
    const resolveTool = options.resolveTool;
    const codeModeTools = new Set(options.codeModeTools ?? DEFAULT_CODE_MODE_TOOLS);

    const logHeaders = new Set(
        (options.logHeaders ?? DEFAULT_LOG_HEADERS).map((h) => h.toLowerCase()),
    );
    const expectedHeaders = new Set(
        (options.expectedHeaders ?? DEFAULT_EXPECTED_HEADERS).map((h) => h.toLowerCase()),
    );
    const suspiciousHeaders = new Set(
        (options.suspiciousHeaders ?? DEFAULT_SUSPICIOUS_HEADERS).map((h) => h.toLowerCase()),
    );

    const logger =
        options.logger ??
        ((event: AuditLogEvent) => {
            console.log(JSON.stringify(event));
        });

    // Validate configuration
    if (!Number.isInteger(slowRequestMs) || slowRequestMs < 0) {
        throw new Error('slowRequestMs must be a non-negative integer');
    }
    if (!Number.isInteger(maxHeaderValueLength) || maxHeaderValueLength <= 0) {
        throw new Error('maxHeaderValueLength must be a positive integer');
    }
    if (!Number.isInteger(maxTotalHeaderBytes) || maxTotalHeaderBytes <= 0) {
        throw new Error('maxTotalHeaderBytes must be a positive integer');
    }
    if (!Number.isInteger(maxMcpBodyBytes) || maxMcpBodyBytes <= 0) {
        throw new Error('maxMcpBodyBytes must be a positive integer');
    }

    return async (c, next) => {
        const start = performance.now();
        let caughtError: unknown = null;

        // Mutable MCP state, created before anything can write to it
        c.set('auditMcp', { routes: [] } satisfies McpAuditState);

        // Parse BEFORE next(): the body must be cloned before anything consumes it
        const parsedMcp = captureMcp
            ? await extractMcpInfo(c, { maxBytes: maxMcpBodyBytes, logArguments: logMcpArguments })
            : null;

        // Builds and writes the audit event. Runs exactly once, either right after
        // next() (normal responses) or when the SSE stream has finished (so tool
        // handlers that run while the stream is consumed are included).
        let emitted = false;
        const emit = (): void => {
            if (emitted) return;
            emitted = true;

            const durationMs = Math.round(performance.now() - start);

            // Determine status
            let status = c.res.status;

            if (caughtError instanceof HTTPException) {
                status = caughtError.status;
            } else if (caughtError !== null && status < 400) {
                status = 500;
            }

            // Determine outcome
            const outcome = status >= 400 || caughtError !== null ? 'failure' : 'success';
            const slow = slowRequestMs > 0 && durationMs >= slowRequestMs;

            // Logging filters
            if (outcome === 'success' && !logSuccess && !slow) return;
            if (outcome === 'failure' && !logFailures) return;

            // Request information
            const requestId = getRequestId(c);
            const client = getClient(c);
            const clientId = client?.id ?? null;
            const ip = getClientIP(c) ?? null;

            // Selected headers
            const headers: Record<string, string> = {};
            for (const headerName of logHeaders) {
                const value = c.req.header(headerName);
                if (value !== undefined) {
                    headers[headerName] = sanitizeHeaderValue(value);
                }
            }

            // Header anomaly detection
            const headerAnomalies = detectHeaderAnomalies
                ? detectHeaderAnomaliesForRequest(c, {
                      expectedHeaders,
                      suspiciousHeaders,
                      maxHeaderValueLength,
                      maxTotalHeaderBytes,
                  })
                : [];

            // Actual audit error
            const error = getAuditError(c, caughtError, status, includeStack);

            // Pull in routes reported via setAuditMcpRouteByRpc() (stateful sessions) for this
            // request's JSON-RPC calls. Each route keeps its own tool name and rpcId;
            // mergeMcpRoutes() matches it to the call by rpcId.
            if (captureMcp) {
                const sessionId = c.req.header('mcp-session-id');
                const state = getOrCreateMcpState(c);

                for (const call of parsedMcp?.calls ?? []) {
                    if (call.rpcId === null) continue;

                    const key = rpcKey(sessionId, call.rpcId);
                    const pending = pendingByRpc.get(key);
                    if (!pending) continue;
                    pendingByRpc.delete(key);

                    for (const entry of pending) {
                        if (state.routes!.length >= MAX_MCP_ROUTES) break;
                        state.routes!.push(entry.route);
                    }
                }
            }

            // MCP info (+ upstream and real API routes set by the gateway router during the request).
            // Read NOW (at emit time), not before next().
            const routed = c.get('auditMcp') as McpAuditState | undefined;
            const mcpInfo = captureMcp
                ? mergeMcpRoutes(parsedMcp, routed, logMcpArguments, resolveTool, codeModeTools)
                : null;

            // Build event
            const serverIdentity = options.serverIdentity ?? {
                name: 'unknown',
                hostname: null,
                ips: [],
                hasNetworkIdentity: false,
            };

            const event: AuditLogEvent = {
                server: serverIdentity.name,
                serverIPs: serverIdentity.ips,
                type: 'audit',
                timestamp: new Date().toISOString(),
                requestId,
                method: c.req.method,
                path: c.req.path,
                status,
                durationMs,
                authMethod: options.authMethod ?? null,
                clientId,
                ip,
                userAgent: c.req.header('user-agent') ?? null,
                headers,
                headerAnomalies,
                outcome,
                slow,
                error,
                mcp: mcpInfo,
            };

            // Logging itself must never break request handling
            try {
                //logger(event); // --> hono logger (is a console.log)
                logEvent(event);
            } catch {
                // Ignore logger failures.
            }
        };

        // Run the rest of the chain with this request's Context available via getAuditContext()
        return auditStorage.run(c, async () => {
            try {
                await next();
            } catch (error) {
                caughtError = error;
                throw error;
            } finally {
                const res = c.res;
                const isEventStream =
                    caughtError === null &&
                    res.body !== null &&
                    (res.headers.get('content-type') ?? '').includes('text/event-stream');

                if (isEventStream) {
                    // With streaming responses next() returns as soon as the headers are
                    // ready; tool calls run later while the body is consumed. Pipe the body
                    // through a TransformStream and log once it closes (or is cancelled).
                    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();

                    res.body!
                        .pipeTo(writable)
                        .catch(() => {
                            // client aborted / upstream error: still log below
                        })
                        .finally(emit);

                    c.res = new Response(readable, res);
                } else {
                    emit();
                }
            }
        });
    };
}

// ============================================================
// Header anomaly detection
// ============================================================

function detectHeaderAnomaliesForRequest(
    c: Context,
    options: HeaderAnomalyOptions,
): HeaderAnomaly[] {
    const anomalies: HeaderAnomaly[] = [];
    let totalHeaderBytes = 0;

    for (const [rawName, value] of c.req.raw.headers) {
        const name = rawName.toLowerCase();

        totalHeaderBytes += name.length + value.length;

        if (!options.expectedHeaders.has(name)) {
            anomalies.push({
                type: 'unexpected_header',
                header: name,
                message: 'Header is outside the configured normal header set.',
                severity: 'low',
            });
        }

        if (options.suspiciousHeaders.has(name)) {
            anomalies.push({
                type: 'suspicious_header',
                header: name,
                message: 'Header belongs to the configured suspicious-header set.',
                severity: 'medium',
            });
        }

        if (value.length > options.maxHeaderValueLength) {
            anomalies.push({
                type: 'oversized_header',
                header: name,
                message: 'Header value exceeds the configured audit threshold.',
                valueLength: value.length,
                severity: 'high',
            });
        }

        if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value)) {
            anomalies.push({
                type: 'invalid_header_value',
                header: name,
                message: 'Header contains control characters.',
                severity: 'high',
            });
        }

        // Suspicious comma-separated duplicate values (forwarding headers)
        if (isForwardingHeader(name) && hasSuspiciousDuplicateValues(value)) {
            anomalies.push({
                type: 'duplicate_header_value',
                header: name,
                message: 'Forwarding header contains suspicious duplicate values.',
                severity: 'medium',
            });
        }

        if (isMethodOverrideHeader(name)) {
            anomalies.push({
                type: 'method_override',
                header: name,
                message: 'HTTP method override header is present.',
                severity: 'medium',
            });
        }
    }

    if (totalHeaderBytes > options.maxTotalHeaderBytes) {
        anomalies.push({
            type: 'header_volume',
            message: 'Total request header volume exceeds the configured audit threshold.',
            valueLength: totalHeaderBytes,
            severity: 'high',
        });
    }

    detectForwardingHeaderConflicts(c, anomalies);
    detectFramingConflict(c, anomalies);

    return deduplicateHeaderAnomalies(anomalies);
}

// ============================================================
// Forwarding headers
// ============================================================

const FORWARDING_HEADERS = data.FORWARDING_HEADERS;

function isForwardingHeader(name: string): boolean {
    return FORWARDING_HEADERS.includes(name);
}

function detectForwardingHeaderConflicts(c: Context, anomalies: HeaderAnomaly[]): void {
    const present: string[] = [];

    for (const header of FORWARDING_HEADERS) {
        if (c.req.header(header) !== undefined) {
            present.push(header);
        }
    }

    // Not automatically malicious: different proxies may legitimately
    // add different headers. Useful anomaly information only.
    if (present.length >= 2) {
        anomalies.push({
            type: 'conflicting_headers',
            relatedHeaders: present,
            message: 'Multiple client-IP/forwarding headers are present.',
            severity: 'medium',
        });
    }

    // Multiple hops are normal behind proxies, so only flag extreme counts.
    const xff = c.req.header('x-forwarded-for');

    if (xff) {
        const ips = xff.split(',').map((v) => v.trim()).filter(Boolean);

        if (ips.length > 10) {
            anomalies.push({
                type: 'conflicting_headers',
                header: 'x-forwarded-for',
                message: 'X-Forwarded-For contains an unusually large number of proxy hops.',
                severity: 'medium',
            });
        }
    }
}

// ============================================================
// Request framing
// ============================================================

function detectFramingConflict(c: Context, anomalies: HeaderAnomaly[]): void {
    const contentLength = c.req.header('content-length');
    const transferEncoding = c.req.header('transfer-encoding');

    if (contentLength !== undefined && transferEncoding !== undefined) {
        anomalies.push({
            type: 'conflicting_headers',
            relatedHeaders: ['content-length', 'transfer-encoding'],
            message: 'Content-Length and Transfer-Encoding are both present.',
            severity: 'high',
        });
    }
}

// ============================================================
// Method override
// ============================================================

function isMethodOverrideHeader(name: string): boolean {
    return (
        name === 'x-http-method-override' ||
        name === 'x-http-method' ||
        name === 'x-method-override'
    );
}

// ============================================================
// Duplicate forwarding values
// ============================================================

function hasSuspiciousDuplicateValues(value: string): boolean {
    const values = value.split(',').map((item) => item.trim()).filter(Boolean);

    if (values.length < 2) return false;

    const normalized = values.map((item) => item.toLowerCase());

    return new Set(normalized).size !== normalized.length;
}

// ============================================================
// Deduplicate anomalies
// ============================================================

function deduplicateHeaderAnomalies(anomalies: HeaderAnomaly[]): HeaderAnomaly[] {
    const seen = new Set<string>();
    const result: HeaderAnomaly[] = [];

    for (const anomaly of anomalies) {
        const key = [
            anomaly.type,
            anomaly.header ?? '',
            (anomaly.relatedHeaders ?? []).join(','),
            anomaly.message,
        ].join('|');

        if (seen.has(key)) continue;

        seen.add(key);
        result.push(anomaly);
    }

    return result;
}

// ============================================================
// Get actual audit error
// ============================================================

function getAuditError(
    c: Context,
    caughtError: unknown,
    status: number,
    includeStack: boolean,
): AuditError | null {
    // 1. Middleware supplied the actual error
    const middlewareError = c.get('auditError') as AuditError | undefined;

    if (middlewareError) {
        return {
            name: sanitizeErrorName(middlewareError.name),
            message: sanitizeErrorMessage(middlewareError.message),
            ...(middlewareError.code ? { code: sanitizeErrorCode(middlewareError.code) } : {}),
            status: middlewareError.status ?? (status >= 400 ? status : 500),
            ...(includeStack && middlewareError.stack
                ? { stack: sanitizeStack(middlewareError.stack) }
                : {}),
        };
    }

    // 2. HTTPException
    if (caughtError instanceof HTTPException) {
        const cause = caughtError.cause;

        if (isAuditExceptionCause(cause)) {
            const name = typeof cause.name === 'string' ? cause.name : 'HTTPException';
            const message =
                typeof cause.message === 'string'
                    ? cause.message
                    : caughtError.message || getHttpStatusDescription(caughtError.status);
            const code = typeof cause.code === 'string' ? cause.code : undefined;
            const stack = typeof cause.stack === 'string' ? cause.stack : caughtError.stack;

            return {
                name: sanitizeErrorName(name),
                message: sanitizeErrorMessage(message),
                ...(code ? { code: sanitizeErrorCode(code) } : {}),
                status: caughtError.status,
                ...(includeStack && stack ? { stack: sanitizeStack(stack) } : {}),
            };
        }

        return {
            name: sanitizeErrorName(caughtError.name || 'HTTPException'),
            message: sanitizeErrorMessage(
                caughtError.message || getHttpStatusDescription(caughtError.status),
            ),
            status: caughtError.status,
            ...(includeStack && caughtError.stack
                ? { stack: sanitizeStack(caughtError.stack) }
                : {}),
        };
    }

    // 3. Normal Error
    if (caughtError instanceof Error) {
        return {
            name: sanitizeErrorName(caughtError.name),
            message: sanitizeErrorMessage(caughtError.message),
            status: status >= 400 ? status : 500,
            ...(includeStack && caughtError.stack
                ? { stack: sanitizeStack(caughtError.stack) }
                : {}),
        };
    }

    // 4. Unknown value
    if (caughtError !== null && caughtError !== undefined) {
        return {
            name: 'UnknownError',
            message: 'An unknown error was thrown',
            status: status >= 400 ? status : 500,
        };
    }

    // 5. HTTP error response without exception
    if (status >= 400) {
        return {
            name: 'HTTPError',
            message: getHttpStatusDescription(status),
            status,
        };
    }

    return null;
}

// ============================================================
// Request ID
// ============================================================

function getRequestId(c: Context): string {
    try {
        return c.get('requestId') ?? c.req.header('x-request-id') ?? 'unknown';
    } catch {
        return c.req.header('x-request-id') ?? 'unknown';
    }
}

// ============================================================
// Client
// ============================================================

interface AuditClient {
    id: string;
}

function getClient(c: Context): AuditClient | null {
    try {
        const client = c.get('client' as never);

        if (
            typeof client === 'object' &&
            client !== null &&
            'id' in client &&
            typeof client.id === 'string'
        ) {
            return { id: client.id };
        }
    } catch {
        // Authentication may not have run yet.
    }

    return null;
}

// ============================================================
// Sanitization
// ============================================================

function sanitizeErrorMessage(message: string): string {
    return message.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 2000);
}

function sanitizeErrorName(name: string): string {
    return /^[A-Za-z][A-Za-z0-9_$.-]{0,100}$/.test(name) ? name : 'Error';
}

function sanitizeErrorCode(code: string): string {
    return /^[A-Z][A-Z0-9_.-]{0,100}$/.test(code) ? code : 'UNKNOWN_ERROR';
}

function sanitizeStack(stack: string): string {
    return stack.replace(/\r/g, '').split('\n').slice(0, 20).join('\n').slice(0, 5000);
}

function sanitizeHeaderValue(value: string): string {
    return value.replace(/[\r\n\t]+/g, ' ').slice(0, 2000);
}

// ============================================================
// HTTP status descriptions
// ============================================================

function getHttpStatusDescription(status: number): string {
    const descriptions: Record<number, string> = {
        400: 'Bad Request',
        401: 'Authentication required',
        403: 'Forbidden',
        404: 'Resource not found',
        405: 'Method not allowed',
        408: 'Request timeout',
        409: 'Conflict',
        413: 'Request entity too large',
        415: 'Unsupported media type',
        422: 'Unprocessable entity',
        429: 'Too many requests',
        500: 'Internal server error',
        501: 'Not implemented',
        502: 'Bad gateway',
        503: 'Service unavailable',
        504: 'Gateway timeout',
    };

    return descriptions[status] ?? `HTTP ${status}`;
}
