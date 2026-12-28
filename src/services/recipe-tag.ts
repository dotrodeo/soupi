// A household's recipe tags: listing, creating, renaming and deleting them, and
// putting them on or taking them off recipes. Names match ignoring case and new ones
// are saved lowercase, like the tag picker in sous-web (lib/tags.ts).
import { Prisma, RecipeTag } from '@prisma/client';

import prisma from '../../prisma';
import { SSEMessageType } from '../../utils/constants';
import { broadcast } from '../../utils/sse';
import { NotFoundError } from '../middleware/errors';

export interface RecipeTagChanges {
    add?: string[];
    recipeIds: number[];
    remove?: string[];
}

/** A rename to a name another of the household's tags already has. */
export class TagNameTakenError extends Error {
    constructor(readonly tag: RecipeTag) {
        super(`There is already a tag "${tag.name}"`);
        this.name = 'TagNameTakenError';
    }
}

/** Creates a tag, or returns the household's existing one of that name. */
export async function createRecipeTag(
    householdId: number,
    name: string,
): Promise<{ created: boolean; tag: RecipeTag }> {
    const existing = findByName(await householdTags(prisma, householdId), name);
    if (existing) return { created: false, tag: existing };
    const tag = await broadcast(householdId, SSEMessageType.RECIPE_UPDATE, 'createRecipeTag', () =>
        insertTag(prisma, householdId, name),
    );
    return { created: true, tag };
}

/** Deletes a tag, which also takes it off every recipe. The recipes stay. */
export async function deleteRecipeTag(householdId: number, id: number): Promise<void> {
    await broadcast<void>(
        householdId,
        SSEMessageType.RECIPE_UPDATE,
        'deleteRecipeTag',
        async () => {
            const { count } = await prisma.recipeTag.deleteMany({ where: { householdId, id } });
            if (!count) throw new NotFoundError(`No tag ${id} in this household`);
        },
    );
}

/** The household's tags A to Z, each with the names of the live recipes that have it. */
export async function listRecipeTags(householdId: number) {
    return prisma.recipeTag.findMany({
        include: {
            recipes: {
                orderBy: { name: 'asc' },
                select: { id: true, name: true },
                where: { deletedAt: null },
            },
        },
        orderBy: { name: 'asc' },
        where: { householdId },
    });
}

/** "  Weeknight  Meals " → "weeknight meals". */
export function normalizeTagName(name: string): string {
    return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Renames a tag on every recipe that has it. */
export async function renameRecipeTag(
    householdId: number,
    id: number,
    name: string,
): Promise<RecipeTag> {
    const tags = await householdTags(prisma, householdId);
    if (!tags.some((t) => t.id === id)) throw new NotFoundError(`No tag ${id} in this household`);
    const taken = findByName(
        tags.filter((t) => t.id !== id),
        name,
    );
    if (taken) throw new TagNameTakenError(taken);
    return broadcast(householdId, SSEMessageType.RECIPE_UPDATE, 'renameRecipeTag', () =>
        prisma.recipeTag.update({
            data: { name: normalizeTagName(name) },
            where: { householdId, id },
        }),
    );
}

/**
 * Adds and removes tags on some recipes, leaving their other tags alone. Tags to add
 * are created when the household lacks them. An unknown recipe, or an unknown tag to
 * remove, changes nothing.
 */
export async function updateRecipeTags(
    householdId: number,
    { add = [], recipeIds, remove = [] }: RecipeTagChanges,
) {
    const ids = [...new Set(recipeIds)];
    return broadcast(householdId, SSEMessageType.RECIPE_UPDATE, 'updateRecipeTags', () =>
        prisma.$transaction(async (tx) => {
            const found = await tx.recipe.findMany({
                select: { id: true },
                where: { deletedAt: null, householdId, id: { in: ids } },
            });
            const missing = ids.filter((id) => !found.some((r) => r.id === id));
            if (missing.length)
                throw new NotFoundError(`No recipe ${missing.join(', ')} in this household`);

            const tags = await householdTags(tx, householdId);
            const disconnect = remove.flatMap((name) => {
                // Tags that differ only in case all go: they read as the same tag.
                const matches = tags.filter(
                    (t) => normalizeTagName(t.name) === normalizeTagName(name),
                );
                if (!matches.length) throw new NotFoundError(`No tag "${name}" in this household`);
                return matches.map(({ id }) => ({ id }));
            });

            const created: RecipeTag[] = [];
            const connect: { id: number }[] = [];
            for (const name of add) {
                let tag = findByName([...tags, ...created], name);
                if (!tag) {
                    tag = await insertTag(tx, householdId, name);
                    created.push(tag);
                }
                connect.push({ id: tag.id });
            }

            for (const id of ids) {
                await tx.recipe.update({
                    data: { tags: { connect, disconnect } },
                    where: { householdId, id },
                });
            }
            const recipes = await tx.recipe.findMany({
                orderBy: { name: 'asc' },
                select: { id: true, name: true, tags: { orderBy: { id: 'asc' } } },
                where: { householdId, id: { in: ids } },
            });
            return { created, recipes };
        }),
    );
}

/** The tag of this name: the same spelling if there is one, else ignoring case. */
function findByName(tags: RecipeTag[], name: string): RecipeTag | undefined {
    const wanted = normalizeTagName(name);
    return (
        tags.find((t) => t.name === name.trim()) ??
        tags.find((t) => normalizeTagName(t.name) === wanted)
    );
}

function householdTags(db: Prisma.TransactionClient, householdId: number): Promise<RecipeTag[]> {
    return db.recipeTag.findMany({ orderBy: { id: 'asc' }, where: { householdId } });
}

/** An upsert, so two people adding the same new tag at once both get it. */
function insertTag(db: Prisma.TransactionClient, householdId: number, rawName: string) {
    const name = normalizeTagName(rawName);
    return db.recipeTag.upsert({
        create: { householdId, name },
        update: {},
        where: { householdId_name: { householdId, name } },
    });
}
