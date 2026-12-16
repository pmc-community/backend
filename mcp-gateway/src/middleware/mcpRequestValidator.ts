
import type { MiddlewareHandler } from 'hono';
import { z } from 'zod';

/**
 * MCP / JSON-RPC request validation middleware.
 *
 * Intended for a Streamable HTTP MCP endpoint.
 * Validates POST requests and leaves the original request body
 * untouched for downstream MCP handlers.
 */

export interface McpRequestValidatorOptions {
  maxBodySize?: number;
}

const MCPR_DEFAULT_MAX_BODY_SIZE = parseInt(process.env.MCPR_DEFAULT_MAX_BODY_SIZE ?? '1024', 1024)
const DEFAULT_MAX_BODY_SIZE = MCPR_DEFAULT_MAX_BODY_SIZE * MCPR_DEFAULT_MAX_BODY_SIZE; // 1 MB

// JSON-RPC request identifiers cannot be null.
const rpcIdSchema = z.union([
  z.string().max(128),
  z.number()
]);

const objectSchema = z.record(
  z.string(),
  z.unknown()
);

// JSON-RPC request.
const rpcRequestSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: rpcIdSchema,
  method: z.string().min(1).max(128),
  params: objectSchema.optional()
}).strict();

// JSON-RPC notification (no ID).
const rpcNotificationSchema = z.object({
  jsonrpc: z.literal('2.0'),
  method: z.string().min(1).max(128),
  params: objectSchema.optional()
}).strict();

// JSON-RPC error response.
const rpcErrorSchema = z.object({
  code: z.number().int(),
  message: z.string(),
  data: z.unknown().optional()
}).strict();

// JSON-RPC response.
const rpcResponseSchema = z.union([
  z.object({
    jsonrpc: z.literal('2.0'),
    id: rpcIdSchema,
    result: z.unknown()
  }).strict(),

  z.object({
    jsonrpc: z.literal('2.0'),
    id: rpcIdSchema,
    error: rpcErrorSchema
  }).strict()
]);

// Supported incoming JSON-RPC messages.
const rpcMessageSchema = z.union([
  rpcRequestSchema,
  rpcNotificationSchema,
  rpcResponseSchema
]);

// Strict MCP tools/call parameters.
const toolCallParamsSchema = z.object({
  name: z.string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9_.-]+$/),

  arguments: objectSchema.optional(),

  _meta: objectSchema.optional()
}).strict();

type RpcId = z.infer<typeof rpcIdSchema>;

function isRecord(
  value: unknown
): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value)
  );
}

function rpcError(
  id: RpcId | null,
  code: number,
  message: string,
  status = 400
) {
  return new Response(
    JSON.stringify({
      jsonrpc: '2.0',
      id,
      error: {
        code,
        message
      }
    }),
    {
      status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store'
      }
    }
  );
}

function getRpcId(value: unknown): RpcId | null {
  if (!isRecord(value)) return null;

  const result = rpcIdSchema.safeParse(value.id);

  return result.success ? result.data : null;
}

export function mcpRequestValidator(
  options: McpRequestValidatorOptions = {}
): MiddlewareHandler {
  const maxBodySize =
    options.maxBodySize ?? DEFAULT_MAX_BODY_SIZE;

  return async (c, next) => {

    // Streamable HTTP GET and DELETE are handled downstream.
    if (c.req.method !== 'POST') {
      return next();
    }

    // Require JSON.
    const contentType = c.req.header('content-type') ?? '';

    if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
      return c.json({
        error: 'Content-Type must be application/json'
      }, 415);
    }

    // Check declared content length first.
    const contentLength = c.req.header('content-length');

    if (contentLength !== undefined) {
      if (!/^\d+$/.test(contentLength)) {
        return c.json({
          error: 'Invalid Content-Length'
        }, 400);
      }

      if (Number(contentLength) > maxBodySize) {
        return c.json({
          error: 'Request body too large'
        }, 413);
      }
    }

    // Clone the request so the downstream MCP handler
    // can still read the original body.
    let rawBody: string;

    try {
      rawBody = await c.req.raw.clone().text();
    } catch {
      return rpcError(null, -32700, 'Unable to read request body');
    }

    // Check actual body size, not only Content-Length.
    const actualSize = new TextEncoder()
      .encode(rawBody)
      .byteLength;

    if (actualSize > maxBodySize) {
      return c.json({
        error: 'Request body too large'
      }, 413);
    }

    // Parse JSON.
    let payload: unknown;

    try {
      payload = JSON.parse(rawBody);
    } catch {
      return rpcError(null, -32700, 'Parse error');
    }

    // Reject arrays, primitives and malformed envelopes.
    const validation = rpcMessageSchema.safeParse(payload);

    if (!validation.success) {
      return rpcError(
        getRpcId(payload),
        -32600,
        'Invalid JSON-RPC request'
      );
    }

    const message = validation.data;

    // Validate MCP tool invocation parameters.
    if (
      'method' in message &&
      message.method === 'tools/call'
    ) {
      if (!('id' in message)) {
        return rpcError(
          null,
          -32600,
          'tools/call must be a request, not a notification'
        );
      }

      const paramsValidation =
        toolCallParamsSchema.safeParse(message.params);

      if (!paramsValidation.success) {
        return rpcError(
          message.id,
          -32602,
          'Invalid tools/call parameters'
        );
      }
    }

    // Valid message: continue to MCP handler.
    await next();
  };
}
