// The MCP endpoint (src/mcp/server.ts), for AI assistants. Off unless MCP_RESOURCE_URL
// is set to the endpoint's public URL, e.g. https://api.example.com/mcp.
//
// Auth is OAuth 2.1 with Clerk as the authorization server: an MCP client finds Clerk
// through the protected resource metadata below, signs the user in there, and sends
// the Clerk OAuth access token. clerkInstrumentHandler() verifies it (signature,
// expiry, and that its audience is this endpoint); session JWTs and demo tokens are
// rejected. The Clerk instance needs the MCP server registered (Agents > MCP servers)
// with "Include Audience" and "Allow public clients" (CIMD) on.
import {
    clerkInstrumentHandler,
    type ClerkOAuthClient,
    protectedResourceMetadataHandler,
} from '@clerk/mcp-tools/express';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { RequestHandler, Router } from 'express';

import { createMcpServer } from '../mcp/server';

type McpRoutesOptions = {
    /** Verifies the OAuth tokens. Defaults to the Clerk client from CLERK_SECRET_KEY (tests pass a fake). */
    clerkClient?: ClerkOAuthClient;
    /** Middleware run ahead of both routes, such as a rate limit. */
    limit?: RequestHandler;
    /** The endpoint's public URL; MCP is off without one. */
    resourceUrl?: null | string;
};

export function mcpResourceUrl(): null | string {
    return process.env.MCP_RESOURCE_URL?.trim() || null;
}

/** The /mcp routes, or null when MCP is off. Mount ahead of the app's session auth. */
export function mcpRoutes({
    clerkClient,
    limit = (_req, _res, next) => next(),
    resourceUrl = mcpResourceUrl(),
}: McpRoutesOptions = {}): null | Router {
    if (!resourceUrl) return null;
    const path = new URL(resourceUrl).pathname;

    const router = Router();
    router.all(
        `/.well-known/oauth-protected-resource${path}`,
        limit,
        protectedResourceMetadataHandler({
            properties: { resource_name: 'Soupson' },
            resourceUrl,
        }),
    );
    router.all(
        path,
        limit,
        clerkInstrumentHandler(createMcpHandler(createMcpServer), {
            ...(clerkClient ? { clerkClient } : {}),
            // Scope hint in the 401 challenge: the user id is all the tools need.
            challengeScopes: ['profile'],
            // Every request needs a token, tools/list included: the classic flow every
            // client knows (a 401 starts sign-in), and nothing is answered anonymously.
            discoverable: false,
            // Don't send usage reports to Clerk.
            reporting: false,
            resourceUrl,
        }),
    );
    return router;
}
