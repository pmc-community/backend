// MCP is not using http requests, so the IP deny list hono moddleware
// does not block not wanted IPs
// this limiter blocks the socket for anything incoming from denied IPs

import type { Server, Socket } from 'node:net';
import * as data from '../data.provider/data';
import { ipMatchesRule } from '../helpers/utilities';

/** Drops TCP connections from denied IPs before any byte is parsed. */
export function ipSocketGuard(server: Server): void {
    server.on('connection', (socket: Socket) => {
        // Dual-stack listeners report IPv4 peers as ::ffff:a.b.c.d
        const remote = socket.remoteAddress?.replace(/^::ffff:(?=\d+\.)/i, '');

        // Fail closed if the address is unknown
        const denied =
            !remote || data.GLOBAL_IP_DENY.some((rule) => ipMatchesRule(remote, rule));

        if (denied) {
            console.warn(`[ip-deny] dropped connection from ${remote ?? 'unknown'}`);
            socket.resetAndDestroy(); // TCP RST, no response (Node 18.3+)
        }
    });
}