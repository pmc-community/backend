export interface AuditError {
    name: string;
    message: string;
    stack?: string;
    status?: number;
    code?: string;
    details?: unknown;
}


export type Variables = {
    client: {
        id: string;
        scopes: string[];
    };

    auditError?: AuditError;
};

export const authFailures = new Map<
  string,
  {
    count: number;
    reset: number;
  }
>();


//--------------------------------
// HEADER ANOMALIES
//--------------------------------
export type HeaderAnomalyType =
    | 'unexpected_header'
    | 'suspicious_header'
    | 'oversized_header'
    | 'invalid_header_value'
    | 'conflicting_headers'
    | 'duplicate_header_value'
    | 'header_volume'
    | 'method_override';

export interface HeaderAnomalyOptions {
    expectedHeaders: Set<string>;
    suspiciousHeaders: Set<string>;
    maxHeaderValueLength: number;
    maxTotalHeaderBytes: number;
}

export interface HeaderAnomaly {
    type: HeaderAnomalyType;
    header?: string;
    relatedHeaders?: string[];
    message: string;
    valueLength?: number;
    severity: 'low' | 'medium' | 'high';
}

//--------------------------------
// AUDIT LOG EVENT
//--------------------------------
export interface AuditLogEvent {
    server: string | null;
    serverIPs: string[];
    type: 'audit';
    timestamp: string;
    requestId: string;
    method: string;
    path: string;
    status: number;
    durationMs: number;
    clientId: string | null;
    authMethod: string | null,
    ip: string | null;
    userAgent: string | null;
    headers: Record<string, string>;
    headerAnomalies: HeaderAnomaly[];
    outcome: 'success' | 'failure';
    slow: boolean;
    error: AuditError | null;
    mcp?: McpAuditInfo | null;
}

//--------------------------------
// MCP AUDIT
//--------------------------------

// Internal shape reported by the gateway router (setAuditMcpRoute / setAuditMcpRouteByRpc)
export interface McpAuditRoute {
    method: string;
    path: string;
    resolvedPath?: string;
    url?: string;
    status?: number;
    requestId?: string;          // upstream X-Request-Id response header
    responseTimeStamp?: string;  // upstream Date response header
}

// Shape that is written to the log, per JSON-RPC call
export interface McpAuditHttp {
    tool?: string;
    method: string;
    route: string;
    url?: string;
    resolvedPath?: string;
    status?: number;
    requestId?: string;
    responseTimeStamp?: string;
}

// McpAuditCall:  http?: McpAuditHttp[];   (was a single object)
// Route entries in McpAuditState.routes and McpAuditInfo.unmatchedRoutes:  rpcId?: string | number;

export interface McpAuditCall {
    rpcMethod: string;
    rpcId: string | number | null;
    tool?: string;
    prompt?: string;
    resource?: string;
    argumentKeys?: string[];
    arguments?: unknown;
    http?: McpAuditHttp[];   // was: http?: McpAuditHttp
}

export interface McpAuditInfo {
    calls: McpAuditCall[];
    upstream?: string;
    // API routes the router reported that could not be matched to a JSON-RPC call
    // (typically a tool name mismatch, or the request body could not be parsed).
    unmatchedRoutes?: Array<McpAuditRoute & { tool: string }>;
}

// Mutable per-request state, written by the gateway router, read by the audit middleware
export interface McpAuditState {
    upstream?: string;
    routes?: Array<McpAuditRoute & { tool: string }>;
}

// RESOURCES
import type {
  ReadResourceResult,
  Resource,
  ResourceTemplate,
} from '@modelcontextprotocol/sdk/types.js'

export type ResourceContents = ReadResourceResult['contents']

export interface ResourcePage {
  resources: Resource[]
  nextCursor?: string
}

export interface ResourceProvider {
  readonly name: string
  /** URI schemes this provider can read, without the colon. */
  readonly schemes: readonly string[]
  readonly templates: ResourceTemplate[]
  list(cursor?: string): Promise<ResourcePage>
  read(uri: string): Promise<ResourceContents>
}

interface GoogleAuthConfig {
  issuer?: string
  jwksUri?: string
  clientId?: string
  allowedDomains?: string
  allowedEmails?: string
}

interface AuthConfig {
  method?: string
  skipPaths?: string
  google?: GoogleAuthConfig
  // keep your existing fields: resource, auth0, keycloak, ...
}