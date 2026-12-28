// Tools that remove pantry items: deleting one, and merging duplicates.
import type { McpServer } from '@modelcontextprotocol/server';

import { z } from 'zod';

import prisma from '../../../prisma';
import { NotFoundError } from '../../middleware/errors';
import { deletePantryItem } from '../../services/pantry';
import { mergePantryItems, pantryItemUses } from '../../services/pantry-merge';
import {
    dayKey,
    DESTRUCTIVE,
    householdId,
    mcpUserId,
    resolveHousehold,
    run,
    ToolError,
} from '../context';

// Ids only, no names: duplicates share a name, so a name could pick the wrong one.
const itemId = z.number().int().positive();

export function registerPantryCleanupTools(server: McpServer) {
    server.registerTool(
        'merge_pantry_items',
        {
            annotations: DESTRUCTIVE,
            description:
                'Merge duplicate pantry items into one and delete the others. Recipes and meals that used ' +
                'any of them use the kept item afterwards. The kept item keeps its name; it ends up in ' +
                'stock, a favorite and on the shopping list if any of them was, with the soonest expiry ' +
                'date. Quantities are not added up: check the result and fix the quantity with ' +
                'update_pantry_item if needed. There is no undo, so confirm with the user which items to merge.',
            inputSchema: z.object({
                householdId,
                keepItemId: itemId.describe('The item to keep, an id from get_pantry.'),
                mergeItemIds: z
                    .array(itemId)
                    .min(1)
                    .max(20)
                    .describe('The duplicates to merge into it and delete, ids from get_pantry.'),
            }),
            title: 'Merge pantry items',
        },
        (args, ctx) =>
            run(async () => {
                if (args.mergeItemIds.includes(args.keepItemId))
                    throw new ToolError('keepItemId can’t also be in mergeItemIds.');
                const household = await resolveHousehold(mcpUserId(ctx), args.householdId);
                const { ingredientLinks, item, meals, merged } = await mergePantryItems(
                    household.id,
                    args.keepItemId,
                    args.mergeItemIds,
                );
                return {
                    household,
                    item: summary(item),
                    merged: merged.map(summary),
                    movedIngredientLinks: ingredientLinks,
                    updatedMeals: meals,
                };
            }),
    );

    server.registerTool(
        'delete_pantry_item',
        {
            annotations: DESTRUCTIVE,
            description:
                'Delete a pantry item the household no longer wants listed. For a duplicate, use ' +
                'merge_pantry_items instead, which keeps recipes and meals connected; for something that ' +
                'ran out, use update_pantry_item. Refuses when a meal or a saved ingredient match uses the ' +
                'item, unless deleteEvenIfUsed is true. There is no undo, so confirm with the user first.',
            inputSchema: z.object({
                deleteEvenIfUsed: z
                    .boolean()
                    .optional()
                    .describe(
                        'Delete it although meals or ingredient matches use it. Meals lose the item; ' +
                            'the ingredients go back to matching by name. Default false.',
                    ),
                householdId,
                itemId: itemId.describe('A pantry item id from get_pantry.'),
            }),
            title: 'Delete pantry item',
        },
        (args, ctx) =>
            run(async () => {
                const household = await resolveHousehold(mcpUserId(ctx), args.householdId);
                const notFound = `No pantry item ${args.itemId} in ${household.name}.`;
                const item = await prisma.pantryItem.findFirst({
                    where: {
                        deletedAt: null,
                        id: args.itemId,
                        pantry: { deletedAt: null, householdId: household.id },
                    },
                });
                if (!item) throw new NotFoundError(notFound);
                const usedBy = await pantryItemUses(household.id, item.id);
                if (
                    !args.deleteEvenIfUsed &&
                    (usedBy.meals.length > 0 || usedBy.ingredientLinks.length > 0)
                ) {
                    const uses = [
                        usedBy.meals.length > 0 && `meals: ${usedBy.meals.join(', ')}`,
                        usedBy.ingredientLinks.length > 0 &&
                            `saved ingredient matches: ${usedBy.ingredientLinks.join(', ')}`,
                    ].filter(Boolean);
                    throw new ToolError(
                        `"${item.name}" is still used by ${uses.join('; ')}. If it’s a duplicate, use ` +
                            'merge_pantry_items. To delete it anyway, pass deleteEvenIfUsed.',
                    );
                }
                if (!(await deletePantryItem(household.id, item.pantryId, item.id)))
                    throw new NotFoundError(notFound);
                return { deleted: summary(item), household, wasUsedBy: usedBy };
            }),
    );
}

function summary(item: {
    expiresAt: Date | null;
    id: number;
    isInShoppingList: boolean;
    isInStock: boolean;
    isLow: boolean;
    name: string;
    quantity: null | string;
}) {
    return {
        expiresOn: dayKey(item.expiresAt),
        id: item.id,
        isInShoppingList: item.isInShoppingList,
        name: item.name,
        quantity: item.quantity,
        status: item.isInStock ? (item.isLow ? 'low' : 'in_stock') : 'out_of_stock',
    };
}
