// Swap groups: ingredients a household uses in place of each other ("vegetable oil",
// "peanut oil"), so a recipe that calls for one is ready when another is in stock.
import { SwapGroup } from '@prisma/client';

import prisma from '../../prisma';
import { SSEMessageType } from '../../utils/constants';
import { broadcast } from '../../utils/sse';
import { NotFoundError } from '../middleware/errors';
import { normalizeIngredientName } from './ingredient-link';

export async function deleteSwapGroup(householdId: number, id: number): Promise<void> {
    await broadcast<void>(
        householdId,
        SSEMessageType.PANTRY_UPDATE,
        'deleteSwapGroup',
        async () => {
            const { count } = await prisma.swapGroup.deleteMany({ where: { householdId, id } });
            if (!count) throw new NotFoundError('Swap group not found');
        },
    );
}

export async function listSwapGroups(householdId: number): Promise<SwapGroup[]> {
    return prisma.swapGroup.findMany({
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        where: { householdId },
    });
}

/** Turns swaps for one ingredient off (or back on) in one recipe. Kept on the recipe
 *  by ingredient name, because saving a recipe recreates its ingredient rows. */
export async function setRecipeSwap(
    householdId: number,
    recipeId: number,
    { allowed, name }: { allowed: boolean; name: string },
): Promise<{ noSwaps: string[] }> {
    const key = normalizeIngredientName(name);
    return broadcast(householdId, SSEMessageType.RECIPE_UPDATE, 'setRecipeSwap', async () => {
        const recipe = await prisma.recipe.findFirst({
            select: { noSwaps: true },
            where: { deletedAt: null, householdId, id: recipeId },
        });
        if (!recipe) throw new NotFoundError('Recipe not found');
        const others = recipe.noSwaps.filter((n) => n !== key);
        return prisma.recipe.update({
            data: { noSwaps: allowed ? others : [...others, key] },
            select: { noSwaps: true },
            where: { householdId, id: recipeId },
        });
    });
}

/** Normalized names, without repeats. */
export function uniqueNames(items: string[]): string[] {
    return [...new Set(items.map(normalizeIngredientName))];
}

/** Creates a group, or with an id replaces one of this household's. */
export async function upsertSwapGroup(
    householdId: number,
    { id, items, name }: { id?: number; items: string[]; name: string },
): Promise<SwapGroup> {
    const data = { items: uniqueNames(items), name };
    return broadcast<SwapGroup>(
        householdId,
        SSEMessageType.PANTRY_UPDATE,
        'upsertSwapGroup',
        async () => {
            if (!id) return prisma.swapGroup.create({ data: { ...data, householdId } });
            const existing = await prisma.swapGroup.findFirst({
                select: { id: true },
                where: { householdId, id },
            });
            if (!existing) throw new NotFoundError('Swap group not found');
            return prisma.swapGroup.update({ data, where: { householdId, id } });
        },
    );
}
