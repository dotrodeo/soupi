import prisma from '../../prisma';
import { SSEMessageType } from '../../utils/constants';
import { broadcast } from '../../utils/sse';

/**
 * Puts several items on the shopping list in one go (e.g. everything the meal
 * plan is missing). `itemIds` are existing pantry items; `names` are ingredients
 * with no pantry item yet. A name matches an existing item case-insensitively,
 * otherwise a new out-of-stock, uncategorized item is created. One live update
 * is sent for the whole batch. Resolves to how many items are now on the list.
 */
export async function addToList(
    householdId: number,
    pantryId: number,
    { itemIds = [], names = [] }: { itemIds?: number[]; names?: string[] },
): Promise<{ added: number }> {
    return broadcast<{ added: number }>(
        householdId,
        SSEMessageType.PANTRY_UPDATE,
        'addToShoppingList',
        async () => {
            // Throws if the pantry isn't this household's.
            await prisma.pantry.findUniqueOrThrow({ where: { householdId, id: pantryId } });

            const unique = [
                ...new Map(names.map((n) => [n.trim().toLowerCase(), n.trim()])).values(),
            ];
            const existing = unique.length
                ? await prisma.pantryItem.findMany({
                      select: { id: true, name: true },
                      where: {
                          deletedAt: null,
                          OR: unique.map((name) => ({
                              name: { equals: name, mode: 'insensitive' as const },
                          })),
                          pantryId,
                      },
                  })
                : [];
            const known = new Set(existing.map((i) => i.name.toLowerCase()));
            const ids = [...new Set([...existing.map((i) => i.id), ...itemIds])];
            const toCreate = unique.filter((n) => !known.has(n.toLowerCase()));

            const [flagged, created] = await prisma.$transaction([
                prisma.pantryItem.updateMany({
                    data: { isInShoppingList: true },
                    where: { deletedAt: null, id: { in: ids }, pantryId },
                }),
                prisma.pantryItem.createMany({
                    data: toCreate.map((name) => ({
                        isInShoppingList: true,
                        isInStock: false,
                        name,
                        pantryId,
                    })),
                }),
            ]);
            return { added: flagged.count + created.count };
        },
    );
}

/**
 * Takes several items off the shopping list in one go ("clear checked"), leaving
 * their stock alone. Safe to repeat: ids already off the list, deleted or not in
 * this pantry are skipped, so a client can resend a batch it's unsure about. One
 * live update is sent for the whole batch. Resolves to how many came off.
 */
export async function removeFromList(
    householdId: number,
    pantryId: number,
    itemIds: number[],
): Promise<{ removed: number }> {
    return broadcast<{ removed: number }>(
        householdId,
        SSEMessageType.PANTRY_UPDATE,
        'removeFromShoppingList',
        async () => {
            // Throws if the pantry isn't this household's.
            await prisma.pantry.findUniqueOrThrow({ where: { householdId, id: pantryId } });

            const { count } = await prisma.pantryItem.updateMany({
                data: { isInShoppingList: false },
                where: { deletedAt: null, id: { in: itemIds }, isInShoppingList: true, pantryId },
            });
            return { removed: count };
        },
    );
}
