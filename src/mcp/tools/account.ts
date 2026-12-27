// whoami: the signed-in user and their households.
import type { McpServer } from '@modelcontextprotocol/server';

import prisma from '../../../prisma';
import { mcpUserId, NO_ACCOUNT, run, ToolError } from '../context';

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
    if (!user) throw new ToolError(NO_ACCOUNT);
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

export function registerAccountTools(server: McpServer) {
    server.registerTool(
        'whoami',
        {
            annotations: { idempotentHint: true, openWorldHint: false, readOnlyHint: true },
            description:
                'The signed-in Sous user: name, email, whether AI features are on for them, ' +
                'and the households they belong to (the default one is used when a tool takes no householdId).',
            title: 'Who am I',
        },
        (ctx) => run(() => getAccount(mcpUserId(ctx))),
    );
}
