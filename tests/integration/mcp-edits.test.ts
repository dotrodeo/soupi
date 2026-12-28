import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { useMcpServer } from '../unit/mcp/harness';

// The MCP tools that edit and delete recipes, meals, pantry items, ingredient matches
// and swap groups, end to end against a real Postgres. Another household's ids are
// always refused and its data left alone.
vi.mock('../../src/services/ingredient', async () => {
    const { default: prisma } = await import('../../prisma');
    return {
        parseIngredients: (id: number) =>
            prisma.recipe.findUniqueOrThrow({
                include: { ingredients: true, tags: true },
                where: { id },
            }),
    };
});

const { default: prisma } = await import('../../prisma');
const { call } = useMcpServer();

type Seeded = Awaited<ReturnType<typeof seed>>;
let ours: Seeded;
let theirs: Seeded;

async function seed(name: string) {
    const household = await prisma.household.create({ data: { name } });
    const householdId = household.id;
    const pantry = await prisma.pantry.create({ data: { householdId, isDefault: true, name } });
    const category = await prisma.itemCategory.create({
        data: { name: 'Produce', pantryId: pantry.id },
    });
    const [onions, rice] = await Promise.all(
        ['green onions', 'rice'].map((item) =>
            prisma.pantryItem.create({
                data: { isInStock: true, name: item, pantryId: pantry.id },
            }),
        ),
    );
    const recipe = await prisma.recipe.create({
        data: {
            cookTime: '10 min',
            householdId,
            ingredients: {
                create: [
                    { item: 'scallions', optional: true, sentence: '2 scallions' },
                    { item: 'rice', sentence: '1 cup rice' },
                ],
            },
            instructions: ['Cook'],
            name: 'Bowl',
            notes: 'Good',
            tags: { create: { householdId, name: 'dinner' } },
        },
    });
    const meal = await prisma.meal.create({
        data: { householdId, items: { create: { pantryItemId: rice.id } }, name: 'Rice' },
    });
    const plan = await prisma.plan.create({ data: { householdId } });
    const day = await prisma.planDay.create({
        data: {
            date: null,
            meals: { connect: { id: meal.id } },
            planId: plan.id,
            recipes: { connect: { id: recipe.id } },
        },
    });
    const group = await prisma.swapGroup.create({
        data: { householdId, items: ['butter', 'ghee'], name: 'Fats' },
    });
    return { category, day, group, householdId, meal, onions, recipe, rice };
}

const recipeRow = (id: number) =>
    prisma.recipe.findUniqueOrThrow({
        include: { ingredients: { orderBy: { id: 'asc' } }, planDays: true, tags: true },
        where: { id },
    });
const statusOf = async (line: string) => {
    const result = await call('get_recipe', { recipeId: ours.recipe.id });
    const { ingredients } = result.structuredContent as {
        ingredients: { line: string; name: string; status: string }[];
    };
    return ingredients.find((i) => i.line === line);
};

beforeEach(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE "Household", "User" RESTART IDENTITY CASCADE');
    theirs = await seed('Theirs');
    ours = await seed('Home');
    await prisma.user.create({
        data: {
            clerkId: 'user_1',
            defaultHouseholdId: ours.householdId,
            email: 'cook@example.com',
            households: { connect: { id: ours.householdId } },
            id: 'user_1',
        },
    });
});
afterAll(() => prisma.$disconnect());

describe('recipes', () => {
    it('changes only the fields given', async () => {
        const result = await call('update_recipe', {
            cookTime: null,
            name: 'Rice bowl',
            recipeId: ours.recipe.id,
        });
        expect(result.isError).toBeFalsy();
        const row = await recipeRow(ours.recipe.id);
        expect(row).toMatchObject({
            cookTime: null,
            instructions: ['Cook'],
            name: 'Rice bowl',
            notes: 'Good',
        });
        expect(row.ingredients).toHaveLength(2);
        expect(row.tags.map((t) => t.name)).toEqual(['dinner']);
    });

    it('replaces the ingredients, keeping an unchanged line optional', async () => {
        await call('update_recipe', {
            ingredients: [{ line: '2 scallions' }, { line: '2 cups rice' }, { line: '1 egg' }],
            recipeId: ours.recipe.id,
        });
        const { ingredients } = await recipeRow(ours.recipe.id);
        expect(ingredients.map((i) => [i.sentence, i.optional])).toEqual([
            ['2 scallions', true],
            ['2 cups rice', false],
            ['1 egg', false],
        ]);
    });

    it('deletes a recipe and takes it off the plan', async () => {
        const result = await call('delete_recipe', { recipeId: ours.recipe.id });
        expect(result.structuredContent).toMatchObject({
            deleted: { name: 'Bowl' },
            removedFromPlan: ['any time'],
        });
        const row = await recipeRow(ours.recipe.id);
        expect(row.deletedAt).not.toBeNull();
        expect(row.planDays).toEqual([]);
        // A deleted recipe can't be edited or deleted again.
        const again = await call('update_recipe', { name: 'x', recipeId: ours.recipe.id });
        expect(again.isError).toBe(true);
    });
});

it('removes "any time" recipes and meals with the id get_meal_plan gives', async () => {
    const { anyTime } = (await call('get_meal_plan')).structuredContent as {
        anyTime: Record<'meals' | 'recipes', { id: number; planDayId: number }[]>;
    };
    const [recipe] = anyTime.recipes;
    const [meal] = anyTime.meals;
    await call('remove_from_meal_plan', { planDayId: recipe.planDayId, recipeId: recipe.id });
    await call('remove_from_meal_plan', { mealId: meal.id, planDayId: meal.planDayId });
    expect((await call('get_meal_plan')).structuredContent).toMatchObject({
        anyTime: { meals: [], recipes: [] },
    });
});

describe('ingredient matches', () => {
    it('sets, lists and clears a match by the name get_recipe gives', async () => {
        const before = await statusOf('2 scallions');
        expect(before).toMatchObject({ name: 'scallions', status: 'not_in_pantry' });

        const set = await call('set_ingredient_match', {
            ingredient: 'Scallions',
            match: 'pantry_item',
            pantryItemId: ours.onions.id,
        });
        expect(set.structuredContent).toMatchObject({ usedByRecipes: [{ name: 'Bowl' }] });
        expect(await statusOf('2 scallions')).toMatchObject({ status: 'in_stock' });
        expect((await call('get_ingredient_matches')).structuredContent).toMatchObject({
            matches: [
                {
                    ingredient: 'scallions',
                    match: 'pantry_item',
                    pantryItem: { name: 'green onions' },
                },
            ],
        });

        await call('set_ingredient_match', { ingredient: 'scallions', match: 'always_have' });
        expect(await statusOf('2 scallions')).toMatchObject({ status: 'always_have' });
        await call('set_ingredient_match', { ingredient: 'scallions', match: 'automatic' });
        expect(await statusOf('2 scallions')).toMatchObject({ status: 'not_in_pantry' });
        expect(await prisma.ingredientLink.count()).toBe(0);
    });

    it.each([
        ['pantry_item without an id', { match: 'pantry_item' }],
        ['an id with another match', { match: 'always_have', pantryItemId: 1 }],
    ])('refuses %s', async (_what, args) => {
        const result = await call('set_ingredient_match', { ingredient: 'rice', ...args });
        expect(result.isError).toBe(true);
        expect(await prisma.ingredientLink.count()).toBe(0);
    });
});

describe('pantry items', () => {
    it('renames, favorites and categorizes an item, then clears the category', async () => {
        const itemId = ours.onions.id;
        const result = await call('update_pantry_item', {
            category: 'produce',
            favorite: true,
            itemId,
            newName: 'Scallions',
        });
        expect(result.structuredContent).toMatchObject({
            item: { category: 'Produce', isFavorite: true, name: 'Scallions' },
        });
        await call('update_pantry_item', { category: null, itemId });
        expect(await prisma.pantryItem.findUniqueOrThrow({ where: { id: itemId } })).toMatchObject({
            categoryId: null,
            isFavorite: true,
            isInStock: true,
            name: 'Scallions',
        });
    });

    it('refuses a taken name and an unknown category, naming the choices', async () => {
        const itemId = ours.onions.id;
        const taken = await call('update_pantry_item', { itemId, newName: 'Rice' });
        expect(JSON.stringify(taken.content)).toContain('merge_pantry_items');
        const unknown = await call('update_pantry_item', { category: 'Frozen', itemId });
        expect(JSON.stringify(unknown.content)).toContain('Produce');
        expect(await prisma.pantryItem.findUniqueOrThrow({ where: { id: itemId } })).toEqual(
            ours.onions,
        );
    });
});

describe('meals', () => {
    it('lists, edits and deletes meals', async () => {
        expect((await call('get_meals')).structuredContent).toMatchObject({
            count: 1,
            meals: [{ name: 'Rice', plannedOn: ['any time'] }],
        });
        const mealId = ours.meal.id;
        // The items stay when only the name changes.
        const renamed = await call('update_meal', { mealId, name: 'Fried rice' });
        expect(renamed.structuredContent).toMatchObject({
            meal: { items: [{ name: 'rice' }], name: 'Fried rice' },
        });
        const items = [{ optional: true, pantryItemId: ours.onions.id }];
        const changed = await call('update_meal', { items, mealId });
        expect(changed.structuredContent).toMatchObject({
            meal: { items: [{ name: 'green onions', optional: true }], name: 'Fried rice' },
        });
        await call('delete_meal', { mealId });
        expect((await call('get_meals')).structuredContent).toMatchObject({ count: 0 });
    });
});

it('deletes a swap group', async () => {
    const result = await call('delete_swap_group', { groupId: ours.group.id });
    expect(result.structuredContent).toMatchObject({ deleted: { name: 'Fats' } });
    expect(await prisma.swapGroup.findMany()).toEqual([theirs.group]);
});

it("refuses another household's ids and changes nothing", async () => {
    const snapshot = async () => ({
        groups: await prisma.swapGroup.findMany(),
        items: await prisma.pantryItem.findMany({ orderBy: { id: 'asc' } }),
        links: await prisma.ingredientLink.findMany(),
        meals: await prisma.meal.findMany({ include: { items: true }, orderBy: { id: 'asc' } }),
        recipe: await recipeRow(theirs.recipe.id),
    });
    const before = await snapshot();
    const calls: [string, Record<string, unknown>][] = [
        ['update_recipe', { name: 'x', recipeId: theirs.recipe.id }],
        ['delete_recipe', { recipeId: theirs.recipe.id }],
        ['update_meal', { mealId: theirs.meal.id, name: 'x' }],
        ['update_meal', { items: [{ pantryItemId: theirs.rice.id }], mealId: ours.meal.id }],
        ['delete_meal', { mealId: theirs.meal.id }],
        ['update_pantry_item', { itemId: theirs.rice.id, newName: 'x' }],
        ['delete_swap_group', { groupId: theirs.group.id }],
        [
            'set_ingredient_match',
            { ingredient: 'rice', match: 'pantry_item', pantryItemId: theirs.rice.id },
        ],
    ];
    for (const [name, args] of calls) {
        expect((await call(name, args)).isError, name).toBe(true);
    }
    expect(await snapshot()).toEqual(before);
});
