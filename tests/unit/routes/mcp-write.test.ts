import { beforeEach, describe, expect, it, vi } from 'vitest';

import { prismaMock } from '../../mocks/prisma';
import { useMcpServer } from '../mcp/harness';

// The MCP write tools: they call the same services as the HTTP routes (mocked here),
// always with the caller's household, and only for ids of that household.
vi.mock('../../../src/services/pantry', () => ({
    deletePantryItem: vi.fn(async () => true),
    getDefaultPantry: vi.fn(async () => ({ id: 30 })),
    upsertPantryItem: vi.fn(async (_h: number, item: object) => ({
        id: 1,
        isInShoppingList: false,
        isInStock: true,
        isLow: false,
        quantity: null,
        ...item,
    })),
}));
vi.mock('../../../src/services/pantry-merge', () => ({
    mergePantryItems: vi.fn(),
    pantryItemUses: vi.fn(async () => ({ ingredientLinks: [], meals: [] })),
}));
vi.mock('../../../src/services/shopping-list', () => ({
    addToList: vi.fn(async () => ({ added: 2 })),
}));
vi.mock('../../../src/services/plan', () => ({
    addMealsToPlanDay: vi.fn(),
    addPlanDay: vi.fn(),
    addRecipesToPlanDay: vi.fn(),
    createPlan: vi.fn(async () => ({ id: 40 })),
    removeMealFromPlanDay: vi.fn(),
    removeRecipeFromPlanDay: vi.fn(),
}));
vi.mock('../../../src/services/meal', () => ({ completeMeal: vi.fn(), upsertMeal: vi.fn() }));
vi.mock('../../../src/services/recipe', () => ({
    completeRecipe: vi.fn(),
    createRecipeFromUrl: vi.fn(),
    upsertRecipe: vi.fn(),
}));
vi.mock('../../../src/middleware/require-ai-access', () => ({
    hasAiAccess: vi.fn(async () => false),
}));

const pantry = await import('../../../src/services/pantry');
const pantryMerge = await import('../../../src/services/pantry-merge');
const shopping = await import('../../../src/services/shopping-list');
const plan = await import('../../../src/services/plan');
const meal = await import('../../../src/services/meal');
const recipe = await import('../../../src/services/recipe');
const { takeImportSlot } = await import('../../../src/mcp/tools/recipe-import');

const { call, connect } = useMcpServer();

const member = { defaultHouseholdId: 2, households: [{ id: 2, name: 'Home' }] };

beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.user.findFirst.mockResolvedValue(member as never);
});

describe('update_pantry_item', () => {
    it('finds an item by name in the household and marks it low', async () => {
        prismaMock.pantryItem.findFirst.mockResolvedValue({
            id: 7,
            isInStock: true,
            name: 'Milk',
            pantryId: 30,
        } as never);
        const result = await call('update_pantry_item', { name: 'milk', stock: 'low' });
        expect(prismaMock.pantryItem.findFirst).toHaveBeenCalledWith({
            where: {
                deletedAt: null,
                name: { equals: 'milk', mode: 'insensitive' },
                pantry: { deletedAt: null, householdId: 2 },
            },
        });
        expect(pantry.upsertPantryItem).toHaveBeenCalledWith(2, {
            id: 7,
            isInStock: true,
            isLow: true,
            name: 'Milk',
            pantryId: 30,
        });
        expect(result.structuredContent).toMatchObject({
            created: false,
            item: { id: 7, status: 'low' },
        });
    });

    it("won't create an item unless asked", async () => {
        prismaMock.pantryItem.findFirst.mockResolvedValue(null);
        const result = await call('update_pantry_item', { name: 'saffron', stock: 'in_stock' });
        expect(result.isError).toBe(true);
        expect(pantry.upsertPantryItem).not.toHaveBeenCalled();

        await call('update_pantry_item', {
            createIfMissing: true,
            name: 'saffron',
            stock: 'in_stock',
        });
        expect(pantry.upsertPantryItem).toHaveBeenCalledWith(
            2,
            expect.objectContaining({ isInStock: true, name: 'saffron', pantryId: 30 }),
        );
    });

    it('refuses an id that is not in the household', async () => {
        prismaMock.pantryItem.findFirst.mockResolvedValue(null);
        const result = await call('update_pantry_item', {
            createIfMissing: true,
            itemId: 99,
            stock: 'low',
        });
        expect(result.isError).toBe(true);
        expect(pantry.upsertPantryItem).not.toHaveBeenCalled();
    });
});

describe('pantry cleanup', () => {
    const leeks = { expiresAt: null, id: 7, isInStock: true, name: 'leeks', pantryId: 30 };

    it('marks both tools destructive, so clients ask first', async () => {
        const client = await connect();
        const { tools } = await client.listTools();
        await client.close();
        expect(tools.filter((t) => t.annotations?.destructiveHint).map((t) => t.name)).toEqual(
            expect.arrayContaining(['merge_pantry_items', 'delete_pantry_item']),
        );
    });

    it('deletes an unused item of the household', async () => {
        prismaMock.pantryItem.findFirst.mockResolvedValue(leeks as never);
        const result = await call('delete_pantry_item', { itemId: 7 });
        expect(prismaMock.pantryItem.findFirst).toHaveBeenCalledWith({
            where: { deletedAt: null, id: 7, pantry: { deletedAt: null, householdId: 2 } },
        });
        expect(pantry.deletePantryItem).toHaveBeenCalledWith(2, 30, 7);
        expect(result.structuredContent).toMatchObject({ deleted: { id: 7, name: 'leeks' } });
    });

    it('refuses to delete an item in use unless told to', async () => {
        prismaMock.pantryItem.findFirst.mockResolvedValue(leeks as never);
        vi.mocked(pantryMerge.pantryItemUses).mockResolvedValue({
            ingredientLinks: ['baby leeks'],
            meals: ['Soup'],
        });
        const refused = await call('delete_pantry_item', { itemId: 7 });
        expect(refused.isError).toBe(true);
        expect(JSON.stringify(refused.content)).toMatch(/Soup.*baby leeks.*merge_pantry_items/);
        expect(pantry.deletePantryItem).not.toHaveBeenCalled();

        const result = await call('delete_pantry_item', { deleteEvenIfUsed: true, itemId: 7 });
        expect(pantry.deletePantryItem).toHaveBeenCalledTimes(1);
        expect(result.structuredContent).toMatchObject({ wasUsedBy: { meals: ['Soup'] } });
    });

    it('refuses an id that is not in the household', async () => {
        prismaMock.pantryItem.findFirst.mockResolvedValue(null);
        const result = await call('delete_pantry_item', { deleteEvenIfUsed: true, itemId: 99 });
        expect(result.isError).toBe(true);
        expect(pantry.deletePantryItem).not.toHaveBeenCalled();
    });

    it('merges in the household and reports what moved', async () => {
        vi.mocked(pantryMerge.mergePantryItems).mockResolvedValue({
            ingredientLinks: ['baby leeks'],
            item: leeks,
            meals: ['Soup'],
            merged: [{ ...leeks, id: 8, quantity: '2' }],
        } as never);
        const result = await call('merge_pantry_items', { keepItemId: 7, mergeItemIds: [8] });
        expect(pantryMerge.mergePantryItems).toHaveBeenCalledWith(2, 7, [8]);
        expect(result.structuredContent).toMatchObject({
            item: { id: 7 },
            merged: [{ id: 8, quantity: '2' }],
            movedIngredientLinks: ['baby leeks'],
            updatedMeals: ['Soup'],
        });
    });

    it('refuses to merge an item into itself', async () => {
        const result = await call('merge_pantry_items', { keepItemId: 7, mergeItemIds: [7, 8] });
        expect(result.isError).toBe(true);
        expect(pantryMerge.mergePantryItems).not.toHaveBeenCalled();
    });
});

describe('shopping list', () => {
    it('adds by id and name to the household pantry', async () => {
        const result = await call('add_to_shopping_list', { itemIds: [3], names: ['limes'] });
        expect(shopping.addToList).toHaveBeenCalledWith(2, 30, { itemIds: [3], names: ['limes'] });
        expect(result.structuredContent).toMatchObject({ added: 2 });
    });

    it('checks off only the household’s items, back in stock', async () => {
        prismaMock.pantryItem.findMany.mockResolvedValue([
            { id: 3, name: 'limes', pantryId: 30 },
        ] as never);
        const result = await call('check_off_shopping_list', { itemIds: [3, 99] });
        expect(prismaMock.pantryItem.findMany).toHaveBeenCalledWith({
            where: {
                deletedAt: null,
                id: { in: [3, 99] },
                pantry: { deletedAt: null, householdId: 2 },
            },
        });
        expect(pantry.upsertPantryItem).toHaveBeenCalledTimes(1);
        expect(pantry.upsertPantryItem).toHaveBeenCalledWith(
            2,
            expect.objectContaining({ id: 3, isInShoppingList: false, isInStock: true }),
        );
        expect(result.structuredContent).toMatchObject({ notFound: [99], updated: [{ id: 3 }] });
    });
});

describe('meal plan', () => {
    it('uses the existing plan day for a date', async () => {
        prismaMock.recipe.count.mockResolvedValue(1);
        prismaMock.plan.findFirst.mockResolvedValue({
            id: 40,
            planDays: [{ date: new Date('2026-12-28T12:00:00.000Z'), id: 8 }],
        } as never);
        await call('add_to_meal_plan', { date: '2026-12-28', recipeIds: [5] });
        expect(plan.addPlanDay).not.toHaveBeenCalled();
        expect(plan.addRecipesToPlanDay).toHaveBeenCalledWith(2, { planDayId: 8, recipeIds: [5] });
    });

    it('creates a day at noon UTC when there is none', async () => {
        prismaMock.meal.count.mockResolvedValue(1);
        prismaMock.plan.findFirst.mockResolvedValue({ id: 40, planDays: [] } as never);
        prismaMock.planDay.findFirst.mockResolvedValue({ id: 9 } as never);
        await call('add_to_meal_plan', { date: '2026-12-29', mealIds: [4] });
        expect(plan.addPlanDay).toHaveBeenCalledWith(2, {
            date: new Date('2026-12-29T12:00:00.000Z'),
            planId: 40,
        });
        expect(plan.addMealsToPlanDay).toHaveBeenCalledWith(2, { mealIds: [4], planDayId: 9 });
    });

    it("refuses another household's recipe before touching the plan", async () => {
        prismaMock.recipe.count.mockResolvedValue(0);
        const result = await call('add_to_meal_plan', { recipeIds: [5] });
        expect(result.isError).toBe(true);
        expect(prismaMock.plan.findFirst).not.toHaveBeenCalled();
        expect(plan.addRecipesToPlanDay).not.toHaveBeenCalled();
    });

    it('removes a recipe from a day', async () => {
        await call('remove_from_meal_plan', { planDayId: 8, recipeId: 5 });
        expect(plan.removeRecipeFromPlanDay).toHaveBeenCalledWith(2, { planDayId: 8, recipeId: 5 });
    });
});

describe('mark_made', () => {
    it('records a recipe with its pantry usage', async () => {
        prismaMock.recipe.count.mockResolvedValue(1);
        await call('mark_made', { finishedPantryItemIds: [1], rating: 5, recipeId: 5 });
        expect(recipe.completeRecipe).toHaveBeenCalledWith(2, {
            finishedPantryItems: [1],
            rating: 5,
            recipeId: 5,
        });
    });

    it('records a meal', async () => {
        await call('mark_made', { lowPantryItemIds: [2], mealId: 4 });
        expect(meal.completeMeal).toHaveBeenCalledWith(2, 4, { lowPantryItems: [2] });
    });

    it('needs exactly one of recipeId or mealId', async () => {
        const result = await call('mark_made', { mealId: 4, recipeId: 5 });
        expect(result.isError).toBe(true);
    });
});

describe('import_recipe', () => {
    it('imports into the household, AI fallback per the user', async () => {
        vi.mocked(recipe.createRecipeFromUrl).mockResolvedValue({
            id: 12,
            ingredients: [{ sentence: '1 cup rice' }],
            instructions: ['Cook.'],
            name: 'Rice',
            source: 'https://example.com/rice',
        } as never);
        const result = await call('import_recipe', { url: 'https://example.com/rice' });
        expect(recipe.createRecipeFromUrl).toHaveBeenCalledWith(2, 'https://example.com/rice', {
            allowAi: false,
        });
        expect(result.structuredContent).toMatchObject({
            recipe: { id: 12, ingredients: ['1 cup rice'] },
        });
    });

    it('says so when no recipe could be read', async () => {
        vi.mocked(recipe.createRecipeFromUrl).mockRejectedValue(
            new Error('Failed to scrape recipe from URL'),
        );
        const result = await call('import_recipe', { url: 'https://example.com/nothing' });
        expect(result.isError).toBe(true);
    });

    it('limits imports per user', () => {
        const now = Date.now();
        for (let i = 0; i < 10; i++) takeImportSlot('user_limit', now);
        expect(() => takeImportSlot('user_limit', now)).toThrow(/Too many/);
        expect(() => takeImportSlot('user_limit', now + 16 * 60 * 1000)).not.toThrow();
    });
});

describe('create_meal', () => {
    it('saves a meal of pantry items in the household', async () => {
        vi.mocked(meal.upsertMeal).mockResolvedValue({
            id: 21,
            items: [{ optional: false, pantryItem: { name: 'rice' }, pantryItemId: 3 }],
            name: 'Fried rice',
        } as never);
        const result = await call('create_meal', {
            items: [{ pantryItemId: 3 }, { optional: true, pantryItemId: 4 }],
            name: 'Fried rice',
        });
        expect(meal.upsertMeal).toHaveBeenCalledWith(2, {
            items: [{ pantryItemId: 3 }, { optional: true, pantryItemId: 4 }],
            name: 'Fried rice',
        });
        expect(result.structuredContent).toMatchObject({
            meal: { id: 21, items: [{ name: 'rice' }] },
        });
    });

    it("passes on the service's refusal of another household's items", async () => {
        const { NotFoundError } = await import('../../../src/middleware/errors');
        vi.mocked(meal.upsertMeal).mockRejectedValue(new NotFoundError('Pantry item not found'));
        const result = await call('create_meal', { items: [{ pantryItemId: 99 }], name: 'x' });
        expect(result.isError).toBe(true);
    });

    it('needs at least one item', async () => {
        const result = await call('create_meal', { items: [], name: 'Nothing' });
        expect(result.isError).toBe(true);
        expect(meal.upsertMeal).not.toHaveBeenCalled();
    });
});

describe('save_recipe', () => {
    it('creates a new recipe in the household, never editing one', async () => {
        vi.mocked(recipe.upsertRecipe).mockResolvedValue({
            id: 31,
            ingredients: [{}, {}],
            name: 'Lemon pasta',
            tags: [{ name: 'dinner' }],
        } as never);
        const result = await call('save_recipe', {
            ingredients: [{ line: '8 oz spaghetti' }, { line: 'parsley', optional: true }],
            instructions: ['Boil pasta.', 'Toss with lemon.'],
            name: 'Lemon pasta',
            tags: ['Dinner'],
        });
        expect(recipe.upsertRecipe).toHaveBeenCalledWith(2, {
            cookTime: null,
            ingredients: [
                { optional: undefined, sentence: '8 oz spaghetti' },
                { optional: true, sentence: 'parsley' },
            ],
            instructions: ['Boil pasta.', 'Toss with lemon.'],
            name: 'Lemon pasta',
            notes: null,
            prepTime: null,
            servings: null,
            source: null,
            tags: [{ name: 'dinner' }],
        });
        expect(vi.mocked(recipe.upsertRecipe).mock.calls[0][1]).not.toHaveProperty('id');
        expect(result.structuredContent).toMatchObject({ recipe: { id: 31, ingredientCount: 2 } });
    });
});
