// Pantry and shopping list tools (read-only).
import type { McpServer } from '@modelcontextprotocol/server';
import type { ItemCategory, PantryItem } from '@prisma/client';

import { z } from 'zod';

import prisma from '../../../prisma';
import { dayKey, householdId, mcpUserId, READ_ONLY, resolveHousehold, run } from '../context';

type ItemWithCategory = PantryItem & { category: ItemCategory | null };

const EXPIRING_DAYS = 7;

export function registerPantryTools(server: McpServer) {
    server.registerTool(
        'get_pantry',
        {
            annotations: READ_ONLY,
            description:
                'The household’s pantry items with category, quantity, stock status (in_stock, low, ' +
                'out_of_stock), expiry date and whether each is on the shopping list. Filter to see only ' +
                `what's in stock, running low, out of stock, or expiring within ${EXPIRING_DAYS} days. ` +
                'categories lists every category an item can be put in.',
            inputSchema: z.object({
                filter: z
                    .enum(['all', 'in_stock', 'low', 'out_of_stock', 'expiring'])
                    .optional()
                    .describe('Default all. in_stock includes items running low.'),
                householdId,
                query: z.string().optional().describe('Words in the item name.'),
            }),
            title: 'Get pantry',
        },
        (args, ctx) =>
            run(async () => {
                const household = await resolveHousehold(mcpUserId(ctx), args.householdId);
                const soon = new Date(Date.now() + EXPIRING_DAYS * 24 * 60 * 60 * 1000);
                const where = {
                    all: {},
                    expiring: { expiresAt: { lte: soon }, isInStock: true },
                    in_stock: { isInStock: true },
                    low: { isInStock: true, isLow: true },
                    out_of_stock: { isInStock: false },
                }[args.filter ?? 'all'];
                const query = args.query?.trim();
                const items = await householdItems(household.id, {
                    ...where,
                    ...(query ? { name: { contains: query, mode: 'insensitive' } } : {}),
                });
                const categories = await prisma.itemCategory.findMany({
                    orderBy: { sortOrder: 'asc' },
                    where: {
                        deletedAt: null,
                        pantry: { deletedAt: null, householdId: household.id },
                    },
                });
                return {
                    categories: categories.map((c) => c.name),
                    count: items.length,
                    household,
                    items: items.map(itemSummary),
                };
            }),
    );

    server.registerTool(
        'get_shopping_list',
        {
            annotations: READ_ONLY,
            description: 'What’s on the household’s shopping list, grouped by store category.',
            inputSchema: z.object({ householdId }),
            title: 'Get shopping list',
        },
        (args, ctx) =>
            run(async () => {
                const household = await resolveHousehold(mcpUserId(ctx), args.householdId);
                const items = await householdItems(household.id, { isInShoppingList: true });
                const groups = new Map<
                    string,
                    { id: number; name: string; quantity: null | string }[]
                >();
                for (const item of items) {
                    const key = item.category?.name ?? 'Other';
                    groups.set(key, [
                        ...(groups.get(key) ?? []),
                        { id: item.id, name: item.name, quantity: item.quantity },
                    ]);
                }
                return {
                    count: items.length,
                    groups: [...groups].map(([category, groupItems]) => ({
                        category,
                        items: groupItems,
                    })),
                    household,
                };
            }),
    );
}

async function householdItems(householdId: number, where: object = {}) {
    const items = await prisma.pantryItem.findMany({
        include: { category: true },
        orderBy: { name: 'asc' },
        where: { deletedAt: null, pantry: { deletedAt: null, householdId }, ...where },
    });
    // In the app's category order, uncategorized last.
    return items.sort(
        (a, b) =>
            (a.category?.sortOrder ?? Infinity) - (b.category?.sortOrder ?? Infinity) ||
            a.name.localeCompare(b.name),
    );
}

function itemSummary(item: ItemWithCategory) {
    return {
        category: item.category?.name ?? null,
        expiresOn: dayKey(item.expiresAt),
        id: item.id,
        isFavorite: item.isFavorite,
        isInShoppingList: item.isInShoppingList,
        name: item.name,
        quantity: item.quantity,
        status: item.isInStock ? (item.isLow ? 'low' : 'in_stock') : 'out_of_stock',
    };
}
