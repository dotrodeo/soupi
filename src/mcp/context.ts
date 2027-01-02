import type { ServerContext } from '@modelcontextprotocol/server';

// Shared helpers for MCP tools: who is calling, which household, and result shapes.
import { isClerkAuthInfo } from '@clerk/mcp-tools/express';
import he from 'he';
import { z } from 'zod';

import prisma from '../../prisma';
import { isNotFound } from '../middleware/errors';

/** The optional householdId every data tool takes. */
export const householdId = z
    .number()
    .int()
    .positive()
    .optional()
    .describe('A household id from whoami. Defaults to the user’s default household.');

/** Annotations for tools that delete data: clients ask the user before running them. */
export const DESTRUCTIVE = {
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
    readOnlyHint: false,
} as const;

/** Annotations for tools that only read. */
export const READ_ONLY = {
    idempotentHint: true,
    openWorldHint: false,
    readOnlyHint: true,
} as const;

/** Annotations for tools that change data but never delete it. */
export const WRITE = {
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
    readOnlyHint: false,
} as const;

/** A problem to tell the assistant about (a bad id, no account): an isError result. */
export class ToolError extends Error {}

/** The Clerk user id of the verified OAuth token (routes/mcp.ts only lets verified requests in). */
export function mcpUserId(ctx: ServerContext): string {
    const authInfo = ctx.http?.authInfo;
    if (!isClerkAuthInfo(authInfo)) throw new Error('MCP request without a verified Clerk token');
    return authInfo.extra.userId;
}

/**
 * The household a tool works on: `householdId` when given, else the user's default,
 * else their first. Only households the user belongs to, as withHousehold() checks
 * for the HTTP routes; demo users never get here (they have no Clerk OAuth token).
 */
export async function resolveHousehold(
    userId: string,
    householdId?: number,
): Promise<{ id: number; name: string }> {
    const user = await prisma.user.findFirst({
        select: {
            defaultHouseholdId: true,
            households: {
                orderBy: { id: 'asc' },
                select: { id: true, name: true },
                where: { deletedAt: null },
            },
        },
        where: { deletedAt: null, id: userId },
    });
    if (!user) throw new ToolError(NO_ACCOUNT);
    const wanted = householdId ?? user.defaultHouseholdId;
    const household =
        user.households.find((h) => h.id === wanted) ??
        (householdId == null ? user.households[0] : undefined);
    if (!household) {
        throw new ToolError(
            householdId == null
                ? 'You are not in a household yet. Open the Soupson app to set one up.'
                : `No household ${householdId} among yours. Call whoami to list them.`,
        );
    }
    return household;
}

export const NO_ACCOUNT =
    'This account has no Soupson data yet. Open the Soupson app and sign in once, then try again.';

type ToolResult = {
    content: { text: string; type: 'text' }[];
    isError?: boolean;
    structuredContent?: Record<string, unknown>;
};

/** "2026-12-18" for a stored date, the day key sous-web groups by. */
export function dayKey(date: Date | null): null | string {
    return date ? date.toISOString().slice(0, 10) : null;
}

/**
 * Runs a tool body: its value becomes the result (text and structuredContent, with
 * HTML entities decoded as handle() does for the HTTP API), and a ToolError or a
 * not-found becomes an isError result the assistant can read and act on.
 */
export async function run(fn: () => Promise<Record<string, unknown>>): Promise<ToolResult> {
    try {
        const data = decodeEntitiesDeep(await fn());
        return {
            content: [{ text: JSON.stringify(data, null, 2), type: 'text' }],
            structuredContent: data,
        };
    } catch (error) {
        if (error instanceof ToolError) return toolError(error.message);
        if (isNotFound(error)) {
            return toolError(
                error instanceof Error && error.name === 'NotFoundError'
                    ? error.message
                    : 'Not found',
            );
        }
        throw error;
    }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function decodeEntitiesDeep(value: any): any {
    if (typeof value === 'string') return he.decode(value);
    if (Array.isArray(value)) return value.map(decodeEntitiesDeep);
    if (value && typeof value === 'object' && !(value instanceof Date)) {
        return Object.fromEntries(
            Object.entries(value).map(([k, v]) => [k, decodeEntitiesDeep(v)]),
        );
    }
    return value;
}

function toolError(message: string): ToolResult {
    return { content: [{ text: message, type: 'text' }], isError: true };
}
