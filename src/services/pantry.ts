import { Pantry, PantryItem } from '@prisma/client';
import prisma from '../../prisma';
import { broadcast } from '../../utils/sse';
import { SSEMessageType } from '../../utils/constants';

/**
 * Returns the household's default pantry.
 *
 * Pantries belong to a household, so a user's default pantry is the one
 * flagged `isDefault` in their current household. If no pantry is flagged
 * (e.g. older data), fall back to the oldest active pantry. Soft-deleted
 * pantries are never returned.
 */
export async function getPantries(householdId: number): Promise<Pantry> {
    return prisma.pantry.findFirstOrThrow({
        where: { householdId, deletedAt: null },
        orderBy: [{ isDefault: 'desc' }, { id: 'asc' }],
        include: {
            pantryItems: {
                where: { deletedAt: null },
                orderBy: { id: 'asc' },
                include: { category: true },
            },
            itemCategories: { orderBy: { sortOrder: 'asc' } },
        },
    });
}

export async function getAllPantryItems(
    householdId: number,
    pantryId: number,
): Promise<PantryItem[]> {
    return prisma.pantryItem.findMany({
        where: { pantryId, pantry: { householdId }, deletedAt: null },
        include: { category: true },
    });
}

export async function getPantryItem(
    householdId: number,
    pantryId: number,
    itemId: number,
): Promise<PantryItem> {
    return prisma.pantryItem.findUniqueOrThrow({
        where: { id: itemId, pantryId, pantry: { householdId } },
        include: { category: true },
    });
}

export async function upsertPantryItem(
    householdId: number,
    item: PantryItem,
): Promise<PantryItem> {
    return await broadcast<PantryItem>(
        householdId,
        SSEMessageType.PANTRY_UPDATE,
        'upsertPantryItem',
        async () => {
            // Validate household access to pantryId
            const pantry = await prisma.pantry.findUniqueOrThrow({
                where: { id: item.pantryId, householdId },
            });

            if (!pantry) {
                throw new Error('Pantry not found or access denied');
            }

            const { id, ...data } = item;

            const existing = await prisma.pantryItem.findFirst({
                where: {
                    OR: [id ? { id } : {}, { name: item.name }],
                },
            });

            if (existing) {
                return prisma.pantryItem.update({
                    where: { id: existing.id },
                    data,
                });
            }

            const newItem = prisma.pantryItem.create({
                data: {
                    ...data,
                },
                include: { category: true },
            });

            return newItem;
        },
    );
}
