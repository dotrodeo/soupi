import type { McpServer } from '@modelcontextprotocol/server';

// whoami: the signed-in user, their profile and their households.
import { clerkClient } from '@clerk/express';

import prisma from '../../../prisma';
import logger from '../../../utils/logger';
import { mcpUserId, NO_ACCOUNT, run, ToolError } from '../context';

export async function getAccount(userId: string) {
    const [user, profile] = await Promise.all([
        prisma.user.findFirst({
            include: {
                households: {
                    orderBy: { id: 'asc' },
                    select: {
                        id: true,
                        members: {
                            orderBy: { createdAt: 'asc' },
                            select: { id: true, name: true },
                            where: { deletedAt: null },
                        },
                        name: true,
                    },
                    where: { deletedAt: null },
                },
            },
            where: { deletedAt: null, demoExpiresAt: null, id: userId },
        }),
        clerkProfile(userId),
    ]);
    if (!user) throw new ToolError(NO_ACCOUNT);
    return {
        aiEnabled: user.aiEnabled,
        defaultHouseholdId: user.defaultHouseholdId,
        email: profile?.email || user.email,
        firstName: profile?.firstName ?? null,
        households: user.households.map((h) => ({
            id: h.id,
            isDefault: h.id === user.defaultHouseholdId,
            // Names only: other members' emails stay private.
            members: h.members.map((m) => ({ isYou: m.id === userId, name: m.name || null })),
            name: h.name,
        })),
        name: profile?.name || user.name || null,
        username: profile?.username ?? null,
    };
}

export function registerAccountTools(server: McpServer) {
    server.registerTool(
        'whoami',
        {
            annotations: { idempotentHint: true, openWorldHint: false, readOnlyHint: true },
            description:
                'The signed-in Sous user: name (use firstName to address them), email, username, whether AI ' +
                'features are on for them, and the households they belong to with each member’s name (the ' +
                'default household is used when a tool takes no householdId).',
            title: 'Who am I',
        },
        (ctx) => run(() => getAccount(mcpUserId(ctx))),
    );
}

/** The user's live Clerk profile (Sous's copy only updates when the app syncs), or null if Clerk can't be reached. */
async function clerkProfile(userId: string) {
    try {
        const u = await clerkClient.users.getUser(userId);
        return {
            email: u.primaryEmailAddress?.emailAddress ?? null,
            firstName: u.firstName,
            name: u.fullName,
            username: u.username,
        };
    } catch (error) {
        logger.warn({ err: error }, 'MCP whoami: Clerk profile lookup failed');
        return null;
    }
}
