// A real MCP client against routes/mcp.ts, with a fake Clerk client standing in for
// OAuth token verification: GOOD_TOKEN is user_1's token for this endpoint.
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import express from 'express';
import { afterAll, beforeAll } from 'vitest';

process.env.CLERK_PUBLISHABLE_KEY = `pk_test_${Buffer.from('clerk.sous.example$').toString('base64')}`;
process.env.CLERK_SECRET_KEY = 'sk_test_x';

export const GOOD_TOKEN = 'oat_good';

/** Starts the MCP routes for the test file; read `base` and `resourceUrl` in tests. */
export function useMcpServer() {
    const state = { base: '', resourceUrl: '' };
    let server: Server;

    const fakeClerk = {
        async authenticateRequest(request: Request, options: { audience: string | string[] }) {
            const token = request.headers.get('authorization')?.replace('Bearer ', '');
            const audiences = [options.audience].flat();
            if (token !== GOOD_TOKEN || !audiences.includes(state.resourceUrl)) {
                return {
                    isAuthenticated: false as const,
                    message: 'invalid',
                    reason: 'token-invalid',
                };
            }
            return {
                isAuthenticated: true as const,
                toAuth: () => ({
                    clientId: 'client_1',
                    getToken: async () => token,
                    id: 'oat_1',
                    isAuthenticated: true,
                    scopes: ['profile'],
                    subject: 'user_1',
                    tokenType: 'oauth_token',
                    userId: 'user_1',
                }),
            };
        },
    };

    beforeAll(async () => {
        const { mcpRoutes } = await import('../../../src/routes/mcp');
        const app = express();
        app.use(express.json());
        server = app.listen(0);
        await new Promise<void>((resolve) => server.once('listening', () => resolve()));
        state.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        state.resourceUrl = `${state.base}/mcp`;
        app.use(mcpRoutes({ clerkClient: fakeClerk, resourceUrl: state.resourceUrl })!);
    });
    afterAll(() => {
        server.close();
    });

    async function connect(token = GOOD_TOKEN) {
        const client = new Client({ name: 'test', version: '1.0.0' });
        await client.connect(
            new StreamableHTTPClientTransport(new URL(state.resourceUrl), {
                requestInit: { headers: { Authorization: `Bearer ${token}` } },
            }),
        );
        return client;
    }

    /** Calls one tool as user_1. */
    async function call(name: string, args: Record<string, unknown> = {}) {
        const client = await connect();
        try {
            return await client.callTool({ arguments: args, name });
        } finally {
            await client.close();
        }
    }

    return { call, connect, state };
}
