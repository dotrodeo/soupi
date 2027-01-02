// Pantry and shopping list write tools. They go through the same services as the
// app, so household members see the change live (SSE).
import type { McpServer } from '@modelcontextprotocol/server';

import { z } from 'zod';

import prisma from '../../../prisma';
import { NotFoundError } from '../../middleware/errors';
import { getDefaultPantry, upsertPantryItem } from '../../services/pantry';
import { addToList } from '../../services/shopping-list';
import { householdId, mcpUserId, resolveHousehold, run, ToolError, WRITE } from '../context';

const itemRef = {
    itemId: z.number().int().positive().optional().describe('A pantry item id from get_pantry.'),
    name: z
        .string()
        .trim()
        .min(1)
        .max(100)
        .optional()
        .describe('The item’s name, when you don’t have its id. Matched without regard to case.'),
};

/** The id of a pantry's category by name (case-insensitive), or an error naming the choices. */
async function findCategoryId(pantryId: number, name: string): Promise<number> {
    const categories = await prisma.itemCategory.findMany({
        orderBy: { sortOrder: 'asc' },
        where: { deletedAt: null, pantryId },
    });
    const category = categories.find((c) => c.name.trim().toLowerCase() === name.toLowerCase());
    if (category) return category.id;
    throw new ToolError(
        `No category "${name}". The categories are: ${categories.map((c) => c.name).join(', ') || 'none yet'}. ` +
            'New ones are added in the Soupson app.',
    );
}

/** A live item of the household's pantry, by id or by name (case-insensitive). */
async function findItem(householdId: number, ref: { itemId?: number; name?: string }) {
    if (!ref.itemId && !ref.name) throw new ToolError('Give an itemId or a name.');
    const item = await prisma.pantryItem.findFirst({
        where: {
            deletedAt: null,
            pantry: { deletedAt: null, householdId },
            ...(ref.itemId
                ? { id: ref.itemId }
                : { name: { equals: ref.name, mode: 'insensitive' as const } }),
        },
    });
    return item;
}

/** Refuses a rename to a name another item of the pantry has: that would make a duplicate. */
async function requireFreeName(item: { id: number; pantryId: number }, name: string) {
    const taken = await prisma.pantryItem.findFirst({
        where: {
            deletedAt: null,
            id: { not: item.id },
            name: { equals: name, mode: 'insensitive' },
            pantryId: item.pantryId,
        },
    });
    if (taken) {
        throw new ToolError(
            `The pantry already has "${taken.name}" (id ${taken.id}). To combine them, use merge_pantry_items.`,
        );
    }
}

const status = (i: { isInShoppingList: boolean; isInStock: boolean; isLow: boolean }) => ({
    isInShoppingList: i.isInShoppingList,
    status: i.isInStock ? (i.isLow ? 'low' : 'in_stock') : 'out_of_stock',
});

export function registerPantryEditTools(server: McpServer) {
    server.registerTool(
        'update_pantry_item',
        {
            annotations: WRITE,
            description:
                'Change a pantry item: mark it in stock, running low or out of stock, set its quantity or ' +
                'expiry date, rename it, mark it a favorite, set its category, or put it on or take it off the ' +
                'shopping list. Find it by itemId or by name; ' +
                'with createIfMissing, a name the pantry doesn’t have adds a new item.',
            inputSchema: z.object({
                ...itemRef,
                category: z
                    .string()
                    .trim()
                    .min(1)
                    .max(100)
                    .nullable()
                    .optional()
                    .describe(
                        'One of the household’s categories (listed by get_pantry), or null for none.',
                    ),
                createIfMissing: z
                    .boolean()
                    .optional()
                    .describe('Add the item when no item has this name. Default false.'),
                expiresOn: z
                    .string()
                    .regex(/^\d{4}-\d{2}-\d{2}$/, 'A date as YYYY-MM-DD')
                    .nullable()
                    .optional()
                    .describe('Expiry date (YYYY-MM-DD), or null to clear it.'),
                favorite: z
                    .boolean()
                    .optional()
                    .describe('Favorites go back on the shopping list when they’re used up.'),
                householdId,
                newName: z
                    .string()
                    .trim()
                    .min(1)
                    .max(100)
                    .optional()
                    .describe(
                        'Rename the item. Recipes match items by name, so check that they still find it ' +
                            '(set_ingredient_match fixes one that doesn’t).',
                    ),
                onShoppingList: z
                    .boolean()
                    .optional()
                    .describe('Put it on (true) or take it off (false) the list.'),
                quantity: z
                    .string()
                    .trim()
                    .max(100)
                    .nullable()
                    .optional()
                    .describe('Free text, e.g. "2 cans".'),
                stock: z
                    .enum(['in_stock', 'low', 'out_of_stock'])
                    .optional()
                    .describe('low means still in stock but running low.'),
            }),
            title: 'Update pantry item',
        },
        (args, ctx) =>
            run(async () => {
                const household = await resolveHousehold(mcpUserId(ctx), args.householdId);
                const pantry = await getDefaultPantry(household.id);
                const existing = await findItem(household.id, args);
                if (!existing) {
                    if (args.itemId)
                        throw new NotFoundError(
                            `No pantry item ${args.itemId} in ${household.name}.`,
                        );
                    if (!args.createIfMissing) {
                        throw new ToolError(
                            `No pantry item named "${args.name}". Check get_pantry, or pass createIfMissing to add it.`,
                        );
                    }
                }
                if (args.newName) {
                    if (!existing) throw new ToolError(`No pantry item "${args.name}" to rename.`);
                    await requireFreeName(existing, args.newName);
                }
                const pantryId = existing?.pantryId ?? pantry.id;
                const categoryId =
                    args.category == null
                        ? args.category
                        : await findCategoryId(pantryId, args.category);
                const item = await upsertPantryItem(household.id, {
                    ...(existing
                        ? { id: existing.id, name: args.newName ?? existing.name }
                        : { name: args.name! }),
                    pantryId,
                    ...(categoryId !== undefined && { categoryId }),
                    ...(args.favorite !== undefined && { isFavorite: args.favorite }),
                    ...(args.stock && {
                        isInStock: args.stock !== 'out_of_stock',
                        isLow: args.stock === 'low',
                    }),
                    ...(args.stock && args.stock !== 'out_of_stock' && !existing?.isInStock
                        ? { purchasedAt: new Date() }
                        : {}),
                    ...(args.quantity !== undefined && { quantity: args.quantity }),
                    ...(args.expiresOn !== undefined && {
                        expiresAt: args.expiresOn
                            ? new Date(`${args.expiresOn}T12:00:00.000Z`)
                            : null,
                    }),
                    ...(args.onShoppingList !== undefined && {
                        isInShoppingList: args.onShoppingList,
                    }),
                });
                return {
                    created: !existing,
                    household,
                    item: {
                        category: item.category?.name ?? null,
                        id: item.id,
                        isFavorite: item.isFavorite,
                        name: item.name,
                        quantity: item.quantity,
                        ...status(item),
                    },
                };
            }),
    );

    server.registerTool(
        'add_to_shopping_list',
        {
            annotations: WRITE,
            description:
                'Put items on the shopping list: pantry items by id, and anything else by name. A name that ' +
                'matches a pantry item (ignoring case) puts that item on the list; a new name adds an item.',
            inputSchema: z.object({
                householdId,
                itemIds: z.array(z.number().int().positive()).max(200).optional(),
                names: z.array(z.string().trim().min(1).max(100)).max(200).optional(),
            }),
            title: 'Add to shopping list',
        },
        (args, ctx) =>
            run(async () => {
                if (!args.itemIds?.length && !args.names?.length)
                    throw new ToolError('Nothing to add.');
                const household = await resolveHousehold(mcpUserId(ctx), args.householdId);
                const pantry = await getDefaultPantry(household.id);
                // addToList ignores ids that aren't this pantry's.
                const { added } = await addToList(household.id, pantry.id, args);
                return { added, household };
            }),
    );

    server.registerTool(
        'check_off_shopping_list',
        {
            annotations: WRITE,
            description:
                'Take items off the shopping list. With bought (the default), they were bought: they go back ' +
                'in stock. With bought false, they’re just removed from the list.',
            inputSchema: z.object({
                bought: z.boolean().optional().describe('Default true.'),
                householdId,
                itemIds: z
                    .array(z.number().int().positive())
                    .min(1)
                    .max(200)
                    .describe('Ids from get_shopping_list.'),
            }),
            title: 'Check off shopping list',
        },
        (args, ctx) =>
            run(async () => {
                const household = await resolveHousehold(mcpUserId(ctx), args.householdId);
                const bought = args.bought ?? true;
                const items = await prisma.pantryItem.findMany({
                    where: {
                        deletedAt: null,
                        id: { in: args.itemIds },
                        pantry: { deletedAt: null, householdId: household.id },
                    },
                });
                const missing = args.itemIds.filter((id) => !items.some((i) => i.id === id));
                for (const item of items) {
                    await upsertPantryItem(household.id, {
                        id: item.id,
                        isInShoppingList: false,
                        name: item.name,
                        pantryId: item.pantryId,
                        ...(bought && { isInStock: true, purchasedAt: new Date() }),
                    });
                }
                return {
                    household,
                    notFound: missing,
                    updated: items.map((i) => ({ id: i.id, name: i.name })),
                };
            }),
    );
}
