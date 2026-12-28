// Cleaning up duplicate pantry items: what still points at an item, and merging
// several items into one without losing those references.
import { PantryItem, Prisma } from '@prisma/client';

import prisma from '../../prisma';
import { SSEMessageType } from '../../utils/constants';
import { broadcast } from '../../utils/sse';
import { NotFoundError } from '../middleware/errors';
import { normalizeIngredientName } from './ingredient-link';

export interface MergeResult {
    /** Ingredient names whose saved match moved to the kept item. */
    ingredientLinks: string[];
    item: PantryItem;
    /** Names of the live meals that now use the kept item instead. */
    meals: string[];
    /** The merged-away items, as they were. */
    merged: PantryItem[];
}

/**
 * The kept item's fields after a merge. Nothing the household has or needs is
 * lost: in stock, favorite and on the list if any of them was. It's low only when
 * every in-stock one was. Quantity is free text, so it can't be added up: the kept
 * item's wins, unless only another one is in stock. Expiry is the soonest in stock.
 */
export function combineItems(keep: PantryItem, others: PantryItem[]) {
    const all = [keep, ...others];
    const stocked = all.filter((i) => i.isInStock);
    const dates = (items: PantryItem[], key: 'expiresAt' | 'purchasedAt') =>
        items.flatMap((i) => (i[key] ? [i[key].getTime()] : []));
    const expires = dates(stocked, 'expiresAt');
    const purchased = dates(stocked.length ? stocked : all, 'purchasedAt');
    return {
        categoryId: all.find((i) => i.categoryId != null)?.categoryId ?? null,
        expiresAt: expires.length ? new Date(Math.min(...expires)) : null,
        isFavorite: all.some((i) => i.isFavorite),
        isInShoppingList: all.some((i) => i.isInShoppingList),
        isInStock: stocked.length > 0,
        isLow: stocked.length > 0 && stocked.every((i) => i.isLow),
        purchasedAt: purchased.length ? new Date(Math.max(...purchased)) : null,
        quantity: (stocked.length ? stocked : all).find((i) => i.quantity)?.quantity ?? null,
    };
}

/**
 * Merges pantry items into `keepId`, all live items of one pantry of this
 * household, and soft-deletes the rest. Recipes don't store pantry item ids: they
 * match by ingredient name, helped by the household's ingredient links. So the
 * links move to the kept item, and a merged item's own name becomes a link when it
 * differs, so recipes that matched it by name still find the kept one. Meals do
 * store ids, and are repointed.
 */
export async function mergePantryItems(
    householdId: number,
    keepId: number,
    mergeIds: number[],
): Promise<MergeResult> {
    const ids = [...new Set(mergeIds)].filter((id) => id !== keepId);
    return broadcast<MergeResult>(
        householdId,
        SSEMessageType.PANTRY_UPDATE,
        'mergePantryItems',
        () =>
            prisma.$transaction(async (tx) => {
                const items = await tx.pantryItem.findMany({
                    where: {
                        deletedAt: null,
                        id: { in: [keepId, ...ids] },
                        pantry: { deletedAt: null, householdId },
                    },
                });
                const find = (id: number) => {
                    const item = items.find((i) => i.id === id);
                    if (!item) throw new NotFoundError(`No pantry item ${id} in this household`);
                    return item;
                };
                const keep = find(keepId);
                const merged = ids.map(find);
                if (merged.some((i) => i.pantryId !== keep.pantryId))
                    throw new NotFoundError('The items are not in the same pantry');

                const { count } = await tx.pantryItem.updateMany({
                    data: { deletedAt: new Date(), isInShoppingList: false },
                    where: { deletedAt: null, id: { in: ids } },
                });
                // Someone else deleted one since we read it: undo everything.
                if (count !== ids.length) throw new NotFoundError('Pantry item not found');

                const ingredientLinks = await moveLinks(tx, householdId, keep, merged);
                const meals = await moveMealItems(tx, keepId, ids);
                const item = await tx.pantryItem.update({
                    data: combineItems(keep, merged),
                    where: { id: keepId },
                });
                return { ingredientLinks, item, meals, merged };
            }),
    );
}

/** What points at a pantry item: saved ingredient matches and live meals, by name. */
export async function pantryItemUses(
    householdId: number,
    itemId: number,
): Promise<{ ingredientLinks: string[]; meals: string[] }> {
    const [links, meals] = await Promise.all([
        prisma.ingredientLink.findMany({
            orderBy: { name: 'asc' },
            select: { name: true },
            where: { householdId, pantryItemId: itemId },
        }),
        prisma.meal.findMany({
            orderBy: { name: 'asc' },
            select: { name: true },
            where: { deletedAt: null, householdId, items: { some: { pantryItemId: itemId } } },
        }),
    ]);
    return { ingredientLinks: links.map((l) => l.name), meals: meals.map((m) => m.name) };
}

async function moveLinks(
    tx: Prisma.TransactionClient,
    householdId: number,
    keep: PantryItem,
    merged: PantryItem[],
): Promise<string[]> {
    const ids = merged.map((i) => i.id);
    const names = [...new Set(merged.map((i) => normalizeIngredientName(i.name)))].filter(
        (name) => name !== normalizeIngredientName(keep.name),
    );
    // Links to the merged items, and links for their names left on an item deleted earlier.
    const where = {
        householdId,
        OR: [
            { pantryItemId: { in: ids } },
            { name: { in: names }, pantryItem: { deletedAt: { not: null } } },
        ],
    };
    const moved = await tx.ingredientLink.findMany({ select: { id: true, name: true }, where });
    await tx.ingredientLink.updateMany({
        data: { pantryItemId: keep.id },
        where: { id: { in: moved.map((l) => l.id) } },
    });
    // A choice the household already made for a name ("always have", another item) stays.
    await tx.ingredientLink.createMany({
        data: names.map((name) => ({ householdId, name, pantryItemId: keep.id })),
        skipDuplicates: true,
    });
    return moved.map((l) => l.name).sort();
}

async function moveMealItems(
    tx: Prisma.TransactionClient,
    keepId: number,
    ids: number[],
): Promise<string[]> {
    const rows = await tx.mealItem.findMany({
        include: { meal: { select: { deletedAt: true, name: true } } },
        orderBy: { id: 'asc' },
        where: { pantryItemId: { in: [keepId, ...ids] } },
    });
    const byMeal = new Map<number, typeof rows>();
    for (const row of rows) byMeal.set(row.mealId, [...(byMeal.get(row.mealId) ?? []), row]);

    const changed: string[] = [];
    for (const mealRows of byMeal.values()) {
        if (mealRows.every((r) => r.pantryItemId === keepId)) continue;
        // A meal lists an item once: keep one row, required if any of them was.
        const row = mealRows.find((r) => r.pantryItemId === keepId) ?? mealRows[0];
        await tx.mealItem.deleteMany({
            where: { id: { in: mealRows.filter((r) => r !== row).map((r) => r.id) } },
        });
        await tx.mealItem.update({
            data: { optional: mealRows.every((r) => r.optional), pantryItemId: keepId },
            where: { id: row.id },
        });
        if (!row.meal.deletedAt) changed.push(row.meal.name);
    }
    return changed.sort();
}
