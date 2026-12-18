import { isClerkAuthInfo } from '@clerk/mcp-tools/express';
// The Sous MCP server: tools that let an AI assistant (Claude, ChatGPT, ...) read and
// change the signed-in user's Sous data. Served at /mcp by routes/mcp.ts, one server
// per request (the 2026-07-28 MCP transport is stateless).
import { McpServer, type ServerContext } from '@modelcontextprotocol/server';

import PackageJson from '../../package.json';
import prisma from '../../prisma';

const INSTRUCTIONS =
    'Sous is a shared household cooking app: recipes, a meal plan, a pantry and a shopping list. ' +
    'Call whoami first to see who is signed in and which households they belong to.';

export function createMcpServer(): McpServer {
    const server = new McpServer(
        { name: 'sous', title: 'Sous', version: PackageJson.version },
        { instructions: INSTRUCTIONS },
    );

    server.registerTool(
        'whoami',
        {
            annotations: { openWorldHint: false, readOnlyHint: true },
            description:
                'The signed-in Sous user: name, email, whether AI features are on for them, ' +
                'and the households they belong to (the default one is used when a tool takes no householdId).',
            title: 'Who am I',
        },
        async (ctx) => {
            const user = await getAccount(mcpUserId(ctx));
            if (!user) {
                return toolError(
                    'This account has no Sous data yet. Open the Sous app and sign in once, then try again.',
                );
            }
            return toolResult(user);
        },
    );

    return server;
}

export async function getAccount(userId: string) {
    const user = await prisma.user.findFirst({
        include: {
            households: {
                orderBy: { id: 'asc' },
                select: { id: true, name: true },
                where: { deletedAt: null },
            },
        },
        where: { deletedAt: null, demoExpiresAt: null, id: userId },
    });
    if (!user) return null;
    return {
        aiEnabled: user.aiEnabled,
        defaultHouseholdId: user.defaultHouseholdId,
        email: user.email,
        households: user.households.map((h) => ({
            ...h,
            isDefault: h.id === user.defaultHouseholdId,
        })),
        name: user.name,
    };
}

/** The Clerk user id of the verified OAuth token (routes/mcp.ts only lets verified requests in). */
export function mcpUserId(ctx: ServerContext): string {
    const authInfo = ctx.http?.authInfo;
    if (!isClerkAuthInfo(authInfo)) throw new Error('MCP request without a verified Clerk token');
    return authInfo.extra.userId;
}

function toolError(message: string) {
    return { content: [{ text: message, type: 'text' as const }], isError: true };
}

function toolResult(data: Record<string, unknown>) {
    return {
        content: [{ text: JSON.stringify(data, null, 2), type: 'text' as const }],
        structuredContent: data,
    };
}
