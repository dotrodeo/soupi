import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prismaMock } from '../../mocks/prisma';

// The /mcp endpoint end to end: a real MCP client against routes/mcp.ts, with a fake
// Clerk client standing in for OAuth token verification.
process.env.CLERK_PUBLISHABLE_KEY = `pk_test_${Buffer.from('clerk.sous.example$').toString('base64')}`;
process.env.CLERK_SECRET_KEY = 'sk_test_x';

const { mcpRoutes } = await import('../../../src/routes/mcp');

const GOOD_TOKEN = 'oat_good';
const fakeClerk = {
    async authenticateRequest(request: Request, options: { audience: string | string[] }) {
        const token = request.headers.get('authorization')?.replace('Bearer ', '');
        const audiences = [options.audience].flat();
        if (token !== GOOD_TOKEN || !audiences.includes(resourceUrl)) {
            return { isAuthenticated: false as const, message: 'invalid', reason: 'token-invalid' };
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

let server: Server;
let base: string;
let resourceUrl: string;

beforeAll(async () => {
    const app = express();
    app.use(express.json());
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    resourceUrl = `${base}/mcp`;
    app.use(mcpRoutes({ clerkClient: fakeClerk, resourceUrl })!);
});
afterAll(() => {
    server.close();
});

async function connect(token: string) {
    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(
        new StreamableHTTPClientTransport(new URL(resourceUrl), {
            requestInit: { headers: { Authorization: `Bearer ${token}` } },
        }),
    );
    return client;
}

describe('mcpRoutes', () => {
    it('is off without a resource URL', () => {
        expect(mcpRoutes({ resourceUrl: null })).toBeNull();
    });

    it('serves protected resource metadata pointing at Clerk', async () => {
        const res = await fetch(`${base}/.well-known/oauth-protected-resource/mcp`);
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.resource).toBe(resourceUrl);
        expect(body.authorization_servers).toEqual(['https://clerk.sous.example']);
        expect(body.resource_name).toBe('Sous');
    });

    it('answers a request without a token with a 401 challenge', async () => {
        const res = await fetch(resourceUrl, {
            body: JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'tools/list' }),
            headers: {
                Accept: 'application/json, text/event-stream',
                'Content-Type': 'application/json',
            },
            method: 'POST',
        });
        expect(res.status).toBe(401);
        expect(res.headers.get('www-authenticate')).toContain(
            `resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`,
        );
    });

    it('rejects a token Clerk does not accept', async () => {
        await expect(connect('oat_bad')).rejects.toThrow();
    });

    it('lists the tools', async () => {
        const client = await connect(GOOD_TOKEN);
        const { tools } = await client.listTools();
        expect(tools.map((t) => t.name)).toContain('whoami');
        await client.close();
    });

    it('whoami returns the token user and their households', async () => {
        prismaMock.user.findFirst.mockResolvedValue({
            aiEnabled: true,
            defaultHouseholdId: 2,
            email: 'cook@example.com',
            households: [
                { id: 2, name: 'Home' },
                { id: 5, name: 'Cabin' },
            ],
            name: 'Cook',
        } as never);
        const client = await connect(GOOD_TOKEN);
        const result = await client.callTool({ arguments: {}, name: 'whoami' });
        expect(prismaMock.user.findFirst).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { deletedAt: null, demoExpiresAt: null, id: 'user_1' },
            }),
        );
        expect(result.isError).toBeFalsy();
        expect(result.structuredContent).toEqual({
            aiEnabled: true,
            defaultHouseholdId: 2,
            email: 'cook@example.com',
            households: [
                { id: 2, isDefault: true, name: 'Home' },
                { id: 5, isDefault: false, name: 'Cabin' },
            ],
            name: 'Cook',
        });
        await client.close();
    });

    it('whoami explains when the user has no Sous account', async () => {
        prismaMock.user.findFirst.mockResolvedValue(null);
        const client = await connect(GOOD_TOKEN);
        const result = await client.callTool({ arguments: {}, name: 'whoami' });
        expect(result.isError).toBe(true);
        await client.close();
    });
});
