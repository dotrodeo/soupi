import { describe, expect, it, vi } from 'vitest';

import { mockRecipe, mockRecipe2, mockTag } from '../../fixtures/recipe';
import '../../mocks/broadcast';
import { prismaMock } from '../../mocks/prisma';

vi.mock('../../../prisma/index', () => ({ default: prismaMock }));
vi.mock('../../../utils/sse', () => ({
    addClient: vi.fn(),
    broadcast: vi.fn(
        async (_hid: number, _type: unknown, _from: string, cb: () => Promise<unknown>) => cb(),
    ),
}));
vi.mock('../../../src/services/ingredient', () => ({
    parseIngredients: vi.fn().mockResolvedValue(mockRecipe),
}));
vi.mock('../../../utils/logger', () => ({ default: { error: vi.fn(), info: vi.fn() } }));
vi.mock('../../../src/services/scraper', () => ({
    scrapeRecipe: vi.fn(),
}));

// Import after mocks are set up
const {
    appendNote,
    completeRecipe,
    createRecipeFromUrl,
    deleteRecipe,
    getAllRecipes,
    getAllRecipeTags,
    getRecipe,
    mentionsOptional,
    toIngredientRow,
    upsertRecipe,
} = await import('../../../src/services/recipe');

describe('getAllRecipeTags()', () => {
    it('returns tags for a household ordered by name', async () => {
        prismaMock.recipeTag.findMany.mockResolvedValue([mockTag]);

        const result = await getAllRecipeTags(1);

        expect(prismaMock.recipeTag.findMany).toHaveBeenCalledWith(
            expect.objectContaining({ orderBy: { name: 'asc' }, where: { householdId: 1 } }),
        );
        expect(result).toEqual([mockTag]);
    });
});

describe('optional ingredients', () => {
    it('spots lines that say optional, as a word', () => {
        expect(mentionsOptional('1 tbsp parsley, optional')).toBe(true);
        expect(mentionsOptional('chili flakes (Optional)')).toBe(true);
        expect(mentionsOptional('2 cups flour')).toBe(false);
        expect(mentionsOptional('optionally garnish')).toBe(false);
    });
    it('turns plain lines into rows, detecting optional', () => {
        expect(toIngredientRow('salt (optional)')).toEqual({
            optional: true,
            sentence: 'salt (optional)',
        });
        expect(toIngredientRow('2 eggs')).toEqual({ optional: false, sentence: '2 eggs' });
    });
    it('keeps an explicit flag, even against the text', () => {
        expect(toIngredientRow({ optional: false, sentence: 'parsley, optional' })).toEqual({
            optional: false,
            sentence: 'parsley, optional',
        });
        expect(toIngredientRow({ optional: true, sentence: 'parsley' })).toEqual({
            optional: true,
            sentence: 'parsley',
        });
        expect(toIngredientRow({ sentence: 'basil, optional' }).optional).toBe(true);
    });
    it('saves the flag with each ingredient', async () => {
        prismaMock.recipe.create.mockResolvedValue(mockRecipe);
        prismaMock.recipe.findUniqueOrThrow.mockResolvedValue(mockRecipe);
        prismaMock.$transaction.mockResolvedValue([]);

        await upsertRecipe(1, {
            ingredients: ['1 cup flour', { optional: true, sentence: 'parsley' }, 'salt, optional'],
            name: 'Pancakes',
        });

        expect(prismaMock.ingredient.createManyAndReturn).toHaveBeenCalledWith({
            data: [
                { optional: false, recipeId: mockRecipe.id, sentence: '1 cup flour' },
                { optional: true, recipeId: mockRecipe.id, sentence: 'parsley' },
                { optional: true, recipeId: mockRecipe.id, sentence: 'salt, optional' },
            ],
        });
    });
});

describe('upsertRecipe()', () => {
    it('creates a new recipe when no id is provided', async () => {
        prismaMock.recipe.create.mockResolvedValue(mockRecipe);
        prismaMock.recipe.findUniqueOrThrow.mockResolvedValue(mockRecipe);
        prismaMock.$transaction.mockResolvedValue([]);

        await upsertRecipe(1, { ingredients: ['1 cup flour'], name: 'Pancakes' });

        expect(prismaMock.recipe.create).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({ householdId: 1, name: 'Pancakes' }),
            }),
        );
    });

    it('still saves when ingredient parsing fails, returning the unparsed recipe', async () => {
        const { parseIngredients } = await import('../../../src/services/ingredient');
        vi.mocked(parseIngredients).mockRejectedValueOnce(
            new Error('NLP parser exited with code 1'),
        );
        prismaMock.recipe.create.mockResolvedValue(mockRecipe);
        prismaMock.recipe.findUniqueOrThrow.mockResolvedValue(mockRecipe);
        prismaMock.$transaction.mockResolvedValue([]);

        const result = await upsertRecipe(1, { ingredients: ['1 cup flour'], name: 'Pancakes' });

        expect(result).toEqual(mockRecipe);
        expect(prismaMock.recipe.findUniqueOrThrow).toHaveBeenCalledWith(
            expect.objectContaining({ where: { id: mockRecipe.id } }),
        );
    });

    it('updates an existing recipe when id is provided', async () => {
        prismaMock.recipe.update.mockResolvedValue(mockRecipe);
        prismaMock.recipe.findUniqueOrThrow.mockResolvedValue(mockRecipe);
        prismaMock.$transaction.mockResolvedValue([]);

        await upsertRecipe(1, { id: 1, name: 'Updated Pancakes' });

        expect(prismaMock.recipe.update).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { householdId: 1, id: 1 },
            }),
        );
    });

    it('finds or creates tags in the household and connects them on create', async () => {
        prismaMock.recipe.create.mockResolvedValue(mockRecipe);
        prismaMock.$transaction.mockResolvedValueOnce([{ ...mockTag, id: 7 }]);

        await upsertRecipe(1, {
            name: 'Tagged Recipe',
            tags: [
                { id: 0, name: 'vegan' },
                { id: 0, name: 'vegan' },
            ],
        });

        expect(prismaMock.recipeTag.upsert).toHaveBeenCalledTimes(1);
        expect(prismaMock.recipeTag.upsert).toHaveBeenCalledWith({
            create: { householdId: 1, name: 'vegan' },
            update: {},
            where: { householdId_name: { householdId: 1, name: 'vegan' } },
        });
        expect(prismaMock.recipe.create).toHaveBeenCalledWith({
            data: { householdId: 1, name: 'Tagged Recipe', tags: { connect: [{ id: 7 }] } },
        });
    });

    it('replaces the tag set on update', async () => {
        prismaMock.recipe.update.mockResolvedValue(mockRecipe);
        prismaMock.$transaction.mockResolvedValueOnce([
            { ...mockTag, id: 7 },
            { ...mockTag, id: 8 },
        ]);

        await upsertRecipe(1, {
            id: 1,
            name: 'Soup',
            tags: [
                { id: 0, name: 'dinner' },
                { id: 0, name: 'quick' },
            ],
        });

        expect(prismaMock.recipe.update).toHaveBeenCalledWith({
            data: { name: 'Soup', tags: { set: [{ id: 7 }, { id: 8 }] } },
            where: { householdId: 1, id: 1 },
        });
    });

    it('clears tags on update when given an empty list', async () => {
        prismaMock.recipe.update.mockResolvedValue(mockRecipe);
        prismaMock.$transaction.mockResolvedValueOnce([]);

        await upsertRecipe(1, { id: 1, name: 'Soup', tags: [] });

        expect(prismaMock.recipe.update).toHaveBeenCalledWith({
            data: { name: 'Soup', tags: { set: [] } },
            where: { householdId: 1, id: 1 },
        });
    });

    it('leaves tags unchanged on update when tags are omitted', async () => {
        prismaMock.recipe.update.mockResolvedValue(mockRecipe);

        await upsertRecipe(1, { id: 1, name: 'Soup' });

        expect(prismaMock.recipeTag.upsert).not.toHaveBeenCalled();
        expect(prismaMock.recipe.update).toHaveBeenCalledWith({
            data: { name: 'Soup' },
            where: { householdId: 1, id: 1 },
        });
    });
});

describe('getAllRecipes()', () => {
    it('returns paginated recipes with default page/limit', async () => {
        prismaMock.recipe.findMany.mockResolvedValue([mockRecipe, mockRecipe2]);

        const results = await getAllRecipes(1);

        expect(prismaMock.recipe.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                skip: 0,
                take: 50,
                where: { deletedAt: null, householdId: 1 },
            }),
        );
        expect(results).toHaveLength(2);
    });

    it('applies custom page and limit', async () => {
        prismaMock.recipe.findMany.mockResolvedValue([mockRecipe]);

        await getAllRecipes(1, { limit: 10, page: 2 });

        expect(prismaMock.recipe.findMany).toHaveBeenCalledWith(
            expect.objectContaining({ skip: 10, take: 10 }),
        );
    });

    it('filters by householdId and excludes soft-deleted', async () => {
        prismaMock.recipe.findMany.mockResolvedValue([]);

        await getAllRecipes(42);

        expect(prismaMock.recipe.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { deletedAt: null, householdId: 42 },
            }),
        );
    });
});

describe('getRecipe()', () => {
    it('returns recipe matching householdId and id', async () => {
        prismaMock.recipe.findUniqueOrThrow.mockResolvedValue(mockRecipe);

        const result = await getRecipe(1, 1);

        expect(prismaMock.recipe.findUniqueOrThrow).toHaveBeenCalledWith(
            expect.objectContaining({ where: { householdId: 1, id: 1 } }),
        );
        expect(result.id).toBe(1);
    });

    it('throws if recipe not found (Prisma throws)', async () => {
        prismaMock.recipe.findUniqueOrThrow.mockRejectedValue(new Error('Not found'));

        await expect(getRecipe(1, 999)).rejects.toThrow('Not found');
    });
});

describe('deleteRecipe()', () => {
    it('soft-deletes by setting deletedAt', async () => {
        prismaMock.recipe.update.mockResolvedValue({ ...mockRecipe, deletedAt: new Date() });

        await deleteRecipe(1, 1);

        expect(prismaMock.recipe.update).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({ deletedAt: expect.any(Date) }),
                where: { householdId: 1, id: 1 },
            }),
        );
    });
});

describe('appendNote()', () => {
    it('starts the notes when there are none', () => {
        expect(appendNote(null, 'Nov 17: more salt')).toBe('Nov 17: more salt');
        expect(appendNote('  \n', 'Nov 17: more salt')).toBe('Nov 17: more salt');
    });
    it('adds the line on its own line', () => {
        expect(appendNote('Use half the chili.\n', 'Nov 17: more salt')).toBe(
            'Use half the chili.\nNov 17: more salt',
        );
    });
});

describe('completeRecipe()', () => {
    it('appends a note to the recipe notes', async () => {
        prismaMock.$transaction.mockImplementation(async (cb: any) => cb(prismaMock));
        prismaMock.recipe.findFirstOrThrow.mockResolvedValue({ ...mockRecipe, notes: 'Old.' });
        prismaMock.recipe.update.mockResolvedValue(mockRecipe);
        prismaMock.pantryItem.findMany.mockResolvedValue([]);
        prismaMock.planDay.findMany.mockResolvedValue([]);

        await completeRecipe(1, { note: 'Nov 17: more salt', recipeId: 1 });

        expect(prismaMock.recipe.update).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({ notes: 'Old.\nNov 17: more salt' }),
            }),
        );
    });

    it('leaves notes alone without a note', async () => {
        prismaMock.$transaction.mockImplementation(async (cb: any) => cb(prismaMock));
        prismaMock.recipe.findFirstOrThrow.mockResolvedValue({ ...mockRecipe, notes: 'Old.' });
        prismaMock.recipe.update.mockResolvedValue(mockRecipe);
        prismaMock.pantryItem.findMany.mockResolvedValue([]);
        prismaMock.planDay.findMany.mockResolvedValue([]);

        await completeRecipe(1, { recipeId: 1 });

        expect(prismaMock.recipe.update.mock.calls[0][0].data).not.toHaveProperty('notes');
    });

    it('increments timesMade and sets lastMade', async () => {
        // $transaction: call the callback
        prismaMock.$transaction.mockImplementation(async (cb: any) => cb(prismaMock));
        prismaMock.recipe.findFirstOrThrow.mockResolvedValue(mockRecipe);
        prismaMock.recipe.update.mockResolvedValue({ ...mockRecipe, timesMade: 1 });
        prismaMock.pantryItem.findMany.mockResolvedValue([]);
        prismaMock.planDay.findMany.mockResolvedValue([]);

        await completeRecipe(1, { rating: 4, recipeId: 1 });

        expect(prismaMock.recipe.update).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    lastMade: expect.any(Date),
                    timesMade: { increment: 1 },
                }),
            }),
        );
    });

    it('marks finished pantry items as out of stock', async () => {
        prismaMock.$transaction.mockImplementation(async (cb: any) => cb(prismaMock));
        prismaMock.recipe.findFirstOrThrow.mockResolvedValue(mockRecipe);
        prismaMock.recipe.update.mockResolvedValue(mockRecipe);
        prismaMock.pantryItem.findMany.mockResolvedValue([{ id: 10, isFavorite: false } as any]);
        prismaMock.pantryItem.update.mockResolvedValue({} as any);
        prismaMock.planDay.findMany.mockResolvedValue([]);

        await completeRecipe(1, { finishedPantryItems: [10], recipeId: 1 });

        expect(prismaMock.pantryItem.update).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({ isInStock: false }),
                where: { id: 10 },
            }),
        );
    });

    it('adds favorite finished items to shopping list', async () => {
        prismaMock.$transaction.mockImplementation(async (cb: any) => cb(prismaMock));
        prismaMock.recipe.findFirstOrThrow.mockResolvedValue(mockRecipe);
        prismaMock.recipe.update.mockResolvedValue(mockRecipe);
        prismaMock.pantryItem.findMany.mockResolvedValue([{ id: 10, isFavorite: true } as any]);
        prismaMock.pantryItem.update.mockResolvedValue({} as any);
        prismaMock.planDay.findMany.mockResolvedValue([]);

        await completeRecipe(1, { finishedPantryItems: [10], recipeId: 1 });

        expect(prismaMock.pantryItem.update).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({ isInShoppingList: true }),
            }),
        );
    });
});

describe('completeRecipe() pantry updates', () => {
    const setup = () => {
        prismaMock.$transaction.mockImplementation(async (cb: any) => cb(prismaMock));
        prismaMock.recipe.findFirstOrThrow.mockResolvedValue(mockRecipe);
        prismaMock.recipe.update.mockResolvedValue(mockRecipe);
        prismaMock.pantryItem.findMany.mockResolvedValue([{ id: 10, isFavorite: false } as any]);
        prismaMock.pantryItem.update.mockResolvedValue({} as any);
        prismaMock.pantryItem.updateMany.mockResolvedValue({ count: 1 });
        prismaMock.planDay.findMany.mockResolvedValue([]);
    };

    it('only touches this household’s pantry items', async () => {
        setup();
        await completeRecipe(1, { finishedPantryItems: [10], recipeId: 1 });
        expect(prismaMock.pantryItem.findMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: { id: { in: [10] }, pantry: { householdId: 1 } } }),
        );
    });

    it('marks low items low and in stock, scoped to the household', async () => {
        setup();
        await completeRecipe(1, { lowPantryItems: [11, 12], recipeId: 1 });
        expect(prismaMock.pantryItem.updateMany).toHaveBeenCalledWith({
            data: { isInStock: true, isLow: true },
            where: { id: { in: [11, 12] }, pantry: { householdId: 1 } },
        });
    });

    it('used up wins over low for the same item', async () => {
        setup();
        await completeRecipe(1, {
            finishedPantryItems: [10],
            lowPantryItems: [10, 11],
            recipeId: 1,
        });
        expect(prismaMock.pantryItem.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: { id: { in: [11] }, pantry: { householdId: 1 } } }),
        );
        expect(prismaMock.pantryItem.update).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({ isInStock: false, isLow: false }),
            }),
        );
    });

    it('skips the low update when there are no low items', async () => {
        setup();
        await completeRecipe(1, { finishedPantryItems: [10], recipeId: 1 });
        expect(prismaMock.pantryItem.updateMany).not.toHaveBeenCalled();
    });
});

describe('createRecipeFromUrl()', () => {
    it('throws when scraper returns null', async () => {
        const { scrapeRecipe } = await import('../../../src/services/scraper');
        vi.mocked(scrapeRecipe).mockResolvedValue(null);

        await expect(createRecipeFromUrl(1, 'https://example.com/recipe')).rejects.toThrow(
            'Failed to scrape recipe from URL',
        );
    });

    it('creates the recipe with its notes and optional ingredients', async () => {
        const { scrapeRecipe } = await import('../../../src/services/scraper');
        vi.mocked(scrapeRecipe).mockResolvedValue({
            cookTime: '30 mins',
            ingredients: ['1 cup flour', 'sliced chilies', 'salt, optional'],
            instructions: ['Mix ingredients'],
            name: 'Scraped Cake',
            notes: 'Video: https://www.youtube.com/watch?v=abc123',
            optionalIngredients: [1],
            prepTime: '1 hour 30 mins',
            servings: '4',
            source: 'https://example.com/recipe',
        });
        prismaMock.recipe.create.mockResolvedValue(mockRecipe);
        prismaMock.recipe.findUniqueOrThrow.mockResolvedValue(mockRecipe);
        prismaMock.$transaction.mockResolvedValue([]);

        await createRecipeFromUrl(1, 'https://example.com/recipe');

        expect(prismaMock.recipe.create).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    cookTime: '30 mins',
                    notes: 'Video: https://www.youtube.com/watch?v=abc123',
                    prepTime: '1 hour 30 mins',
                    source: 'https://example.com/recipe',
                }),
            }),
        );
        expect(prismaMock.ingredient.createManyAndReturn).toHaveBeenCalledWith({
            data: [
                { optional: false, recipeId: mockRecipe.id, sentence: '1 cup flour' },
                { optional: true, recipeId: mockRecipe.id, sentence: 'sliced chilies' },
                { optional: true, recipeId: mockRecipe.id, sentence: 'salt, optional' },
            ],
        });
    });
});
