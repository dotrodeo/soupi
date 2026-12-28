import { afterAll, beforeEach, describe, expect, it } from 'vitest';

// Merging pantry items against a real Postgres: the unique constraints on meal
// items and ingredient links, and that a refused merge changes nothing.
const { default: prisma } = await import('../../prisma');
const { mergePantryItems, pantryItemUses } = await import('../../src/services/pantry-merge');

let household: number;
let pantryId: number;
let other: { household: number; item: number };

const addItem = (name: string, data: object = {}) =>
    prisma.pantryItem.create({ data: { name, pantryId, ...data } });
const addMeal = (name: string, items: { optional?: boolean; pantryItemId: number }[]) =>
    prisma.meal.create({ data: { householdId: household, items: { create: items }, name } });
const mealItems = (mealId: number) =>
    prisma.mealItem.findMany({
        select: { optional: true, pantryItemId: true },
        where: { mealId },
    });
const links = async () =>
    Object.fromEntries(
        (await prisma.ingredientLink.findMany({ where: { householdId: household } })).map((l) => [
            l.name,
            l.pantryItemId,
        ]),
    );

async function seed(name: string) {
    const h = await prisma.household.create({ data: { name } });
    const p = await prisma.pantry.create({ data: { householdId: h.id, name: 'pantry' } });
    return { household: h.id, pantryId: p.id };
}

beforeEach(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE "Household" RESTART IDENTITY CASCADE');
    ({ household, pantryId } = await seed('ours'));
    const theirs = await seed('theirs');
    const item = await prisma.pantryItem.create({
        data: { name: 'leeks', pantryId: theirs.pantryId },
    });
    other = { household: theirs.household, item: item.id };
});
afterAll(() => prisma.$disconnect());

describe('mergePantryItems()', () => {
    it('moves meals and links to the kept item, one row per meal', async () => {
        const keep = await addItem('green onions');
        const dupe = await addItem('Scallions', { isInStock: true, quantity: '1 bunch' });
        const both = await addMeal('both', [
            { optional: true, pantryItemId: keep.id },
            { pantryItemId: dupe.id },
        ]);
        const one = await addMeal('one', [{ optional: true, pantryItemId: dupe.id }]);
        await prisma.ingredientLink.create({
            data: { householdId: household, name: 'spring onions', pantryItemId: dupe.id },
        });
        expect(await pantryItemUses(household, dupe.id)).toEqual({
            ingredientLinks: ['spring onions'],
            meals: ['both', 'one'],
        });

        const result = await mergePantryItems(household, keep.id, [dupe.id]);

        expect(result).toMatchObject({
            ingredientLinks: ['spring onions'],
            item: { id: keep.id, isInStock: true, name: 'green onions', quantity: '1 bunch' },
            meals: ['both', 'one'],
            merged: [{ id: dupe.id }],
        });
        expect(await mealItems(both.id)).toEqual([{ optional: false, pantryItemId: keep.id }]);
        expect(await mealItems(one.id)).toEqual([{ optional: true, pantryItemId: keep.id }]);
        // The merged item's own name still leads to the kept one.
        expect(await links()).toEqual({ scallions: keep.id, 'spring onions': keep.id });
        const gone = await prisma.pantryItem.findUniqueOrThrow({ where: { id: dupe.id } });
        expect(gone.deletedAt).not.toBeNull();
    });

    it("keeps the household's own choice for a merged name, but not a dead link", async () => {
        const keep = await addItem('stock');
        const broth = await addItem('broth');
        const bouillon = await addItem('bouillon');
        const dead = await addItem('old', { deletedAt: new Date() });
        await prisma.ingredientLink.createMany({
            data: [
                { householdId: household, name: 'broth', pantryItemId: null },
                { householdId: household, name: 'bouillon', pantryItemId: dead.id },
            ],
        });
        await mergePantryItems(household, keep.id, [broth.id, bouillon.id]);
        expect(await links()).toEqual({ bouillon: keep.id, broth: null });
    });

    it('adds no link when the names are the same', async () => {
        const keep = await addItem('leeks');
        const dupe = await addItem('Leeks');
        await mergePantryItems(household, keep.id, [dupe.id]);
        expect(await links()).toEqual({});
    });

    it("refuses another household's or a deleted item, changing nothing", async () => {
        const keep = await addItem('leeks');
        const dupe = await addItem('leeks', { isInStock: true });
        const dead = await addItem('leeks', { deletedAt: new Date() });
        const before = JSON.stringify(await prisma.pantryItem.findMany({ orderBy: { id: 'asc' } }));
        for (const [keepId, ids] of [
            [keep.id, [dupe.id, other.item]],
            [other.item, [dupe.id]],
            [keep.id, [dupe.id, dead.id]],
        ] as [number, number[]][]) {
            await expect(mergePantryItems(household, keepId, ids)).rejects.toThrow(
                'No pantry item',
            );
        }
        expect(JSON.stringify(await prisma.pantryItem.findMany({ orderBy: { id: 'asc' } }))).toBe(
            before,
        );
    });
});
