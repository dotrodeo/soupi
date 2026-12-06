import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { RawIdea } from '../../../src/services/meal-ideas-ai';

import { prismaMock } from '../../mocks/prisma';

vi.mock('../../../prisma/index', () => ({ default: prismaMock }));
const generateIdeas = vi.hoisted(() => vi.fn());
vi.mock('../../../src/services/meal-ideas-ai', () => ({ generateIdeas }));

const { checkIdeas, clearCache, dismissIdea, getIdeas, isStaple } = await import(
    '../../../src/services/meal-ideas'
);

const pantry = [
    { id: 1, name: 'chicken thighs' },
    { id: 2, name: 'rice' },
    { id: 3, name: 'eggs' },
    { id: 4, name: 'frozen peas' },
    { id: 5, name: 'soy sauce' },
];
const staples = ['salt', 'black pepper', 'cooking oil', 'garlic'];

function idea(
    name: string,
    ingredients: RawIdea['ingredients'],
    course: RawIdea['course'] = 'main',
): RawIdea {
    return { course, cuisine: 'any', description: `${name}.`, ingredients, minutes: 20, name };
}
const p = (pantryItemId: number, name: string, optional = false) => ({
    name,
    optional,
    pantryItemId,
    source: 'pantry' as const,
});
const s = (name: string) => ({
    name,
    optional: false,
    pantryItemId: null,
    source: 'staple' as const,
});
const m = (name: string, optional = false) => ({
    name,
    optional,
    pantryItemId: null,
    source: 'missing' as const,
});

const friedRice = idea('Chicken fried rice', [
    p(1, 'chicken thighs'),
    p(2, 'cooked rice'),
    p(3, 'eggs'),
    p(4, 'peas'),
    p(5, 'soy sauce'),
    s('vegetable oil'),
    s('garlic'),
    m('scallions', true),
]);

describe('checkIdeas()', () => {
    it('keeps a dish made from pantry items and staples, listing missing extras', () => {
        const { ideas, rejected } = checkIdeas([friedRice], pantry, staples, new Set());

        expect(rejected).toEqual([]);
        expect(ideas).toEqual([
            {
                course: 'main',
                cuisine: 'any',
                description: 'Chicken fried rice.',
                minutes: 20,
                missingOptional: ['scallions'],
                name: 'Chicken fried rice',
                staples: ['vegetable oil', 'garlic'],
                uses: [
                    { name: 'chicken thighs', optional: false, pantryItemId: 1 },
                    { name: 'rice', optional: false, pantryItemId: 2 },
                    { name: 'eggs', optional: false, pantryItemId: 3 },
                    { name: 'frozen peas', optional: false, pantryItemId: 4 },
                    { name: 'soy sauce', optional: false, pantryItemId: 5 },
                ],
            },
        ]);
    });

    it('drops a dish that needs a required ingredient the household lacks', () => {
        const carbonara = idea('Spaghetti carbonara', [
            m('spaghetti'),
            p(3, 'eggs'),
            m('pancetta'),
            s('black pepper'),
        ]);

        const { ideas, rejected } = checkIdeas([carbonara], pantry, staples, new Set());

        expect(ideas).toEqual([]);
        expect(rejected).toEqual([
            { name: 'Spaghetti carbonara', reason: 'needs spaghetti, pancetta' },
        ]);
    });

    it("treats a pantry id that isn't this household's in-stock item as missing", () => {
        const sneaky = idea('Egg fried rice', [p(2, 'rice'), p(3, 'eggs'), p(999, 'scallions')]);

        expect(checkIdeas([sneaky], pantry, staples, new Set()).rejected).toEqual([
            { name: 'Egg fried rice', reason: 'needs scallions' },
        ]);
    });

    it('treats a made-up staple as missing', () => {
        const alfredo = idea('Chicken alfredo', [p(1, 'chicken'), p(2, 'rice'), s('heavy cream')]);

        expect(checkIdeas([alfredo], pantry, staples, new Set()).rejected).toEqual([
            { name: 'Chicken alfredo', reason: 'needs heavy cream' },
        ]);
    });

    it('drops a dish with fewer than two pantry items', () => {
        const eggs = idea('Fried eggs', [p(3, 'eggs'), s('oil'), s('salt')]);

        expect(checkIdeas([eggs], pantry, staples, new Set()).rejected).toEqual([
            { name: 'Fried eggs', reason: 'uses fewer than two pantry items' },
        ]);
    });

    it('lets a side use a single pantry item, but not none', () => {
        const peas = idea('Buttered peas', [p(4, 'peas'), s('salt')], 'side');
        const salad = idea('Green salad', [s('oil'), s('salt')], 'side');

        const { ideas, rejected } = checkIdeas([peas, salad], pantry, staples, new Set());

        expect(ideas.map((i) => [i.name, i.course])).toEqual([['Buttered peas', 'side']]);
        expect(rejected).toEqual([{ name: 'Green salad', reason: 'uses no pantry items' }]);
    });

    it('skips dishes to avoid and repeats, by normalized name', () => {
        const again = { ...friedRice, name: '  chicken  FRIED rice ' };
        const { ideas } = checkIdeas(
            [friedRice, again, { ...friedRice, name: 'Fried rice' }],
            pantry,
            staples,
            new Set(['fried rice']),
        );

        expect(ideas.map((i) => i.name)).toEqual(['Chicken fried rice']);
    });
});

describe('isStaple()', () => {
    it('knows the basics as recipes write them, not lookalikes', () => {
        expect(isStaple('Kosher salt', [])).toBe(true);
        expect(isStaple('freshly ground black pepper', [])).toBe(true);
        expect(isStaple('extra virgin olive oil', [])).toBe(true);
        expect(isStaple('salt, to taste', [])).toBe(true);
        expect(isStaple('bell pepper', [])).toBe(false);
        expect(isStaple('sesame oil', [])).toBe(false);
        expect(isStaple('almond flour', [])).toBe(false);
    });

    it("includes the household's always-have names", () => {
        expect(isStaple('Garlic', ['garlic'])).toBe(true);
        expect(isStaple('garlic cloves', ['garlic'])).toBe(false);
    });
});

describe('getIdeas()', () => {
    const rows = pantry.map((item) => ({
        category: { isNonFood: false, name: 'food' },
        expiresAt: null,
        ...item,
    }));

    beforeEach(() => {
        clearCache();
        generateIdeas.mockReset();
        prismaMock.pantryItem.findMany.mockResolvedValue(rows as never);
        prismaMock.ingredientLink.findMany.mockResolvedValue([{ name: 'garlic' }] as never);
        prismaMock.meal.findMany.mockResolvedValue([]);
        prismaMock.recipe.findMany.mockResolvedValue([]);
        prismaMock.mealIdeaDismissal.findMany.mockResolvedValue([]);
    });

    const threeIdeas = [
        friedRice,
        { ...friedRice, name: 'Oyakodon' },
        { ...friedRice, name: 'Arroz con pollo' },
    ];

    it("asks with this household's in-stock food and staples, and caches the batch", async () => {
        generateIdeas.mockResolvedValue(threeIdeas);

        const first = await getIdeas(7, { steer: 'quick' });
        const second = await getIdeas(7, { steer: 'quick' });

        expect(first.ideas.map((i) => i.name)).toEqual([
            'Chicken fried rice',
            'Oyakodon',
            'Arroz con pollo',
        ]);
        expect(second).toEqual(first);
        expect(generateIdeas).toHaveBeenCalledTimes(1);
        expect(prismaMock.pantryItem.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: {
                    deletedAt: null,
                    isInStock: true,
                    pantry: { deletedAt: null, householdId: 7 },
                },
            }),
        );
        const input = generateIdeas.mock.calls[0][0];
        expect(input.staples).toContain('garlic');
        expect(input.steer).toBe('quick');
        expect(input.pantry.every((item: { useSoon: boolean }) => !item.useSoon)).toBe(true);
    });

    it('leaves out non-food items', async () => {
        prismaMock.pantryItem.findMany.mockResolvedValue([
            ...rows,
            {
                category: { isNonFood: true, name: 'cleaning' },
                expiresAt: null,
                id: 9,
                name: 'bleach',
            },
        ] as never);
        generateIdeas.mockResolvedValue(threeIdeas);

        await getIdeas(7, {});

        expect(
            generateIdeas.mock.calls[0][0].pantry.map((i: { id: number }) => i.id),
        ).not.toContain(9);
    });

    it('marks expiring items "use soon" only when the steer asks', async () => {
        const soon = new Date(Date.now() + 24 * 60 * 60 * 1000);
        prismaMock.pantryItem.findMany.mockResolvedValue(
            rows.map((row) => (row.id === 1 ? { ...row, expiresAt: soon } : row)) as never,
        );
        generateIdeas.mockResolvedValue(threeIdeas);

        await getIdeas(7, {});
        await getIdeas(7, { steer: "use what's expiring" });

        const useSoon = (call: number) =>
            generateIdeas.mock.calls[call][0].pantry
                .filter((i: { useSoon: boolean }) => i.useSoon)
                .map((i: { id: number }) => i.id);
        expect(useSoon(0)).toEqual([]);
        expect(useSoon(1)).toEqual([1]);
    });

    it('asks once more, naming what was rejected, when too few ideas survive', async () => {
        const carbonara = idea('Carbonara', [m('spaghetti'), p(3, 'eggs')]);
        generateIdeas
            .mockResolvedValueOnce([friedRice, carbonara])
            .mockResolvedValueOnce([{ ...friedRice, name: 'Oyakodon' }, friedRice]);

        const { ideas } = await getIdeas(7, {});

        expect(ideas.map((i) => i.name)).toEqual(['Chicken fried rice', 'Oyakodon']);
        expect(generateIdeas).toHaveBeenCalledTimes(2);
        const retry = generateIdeas.mock.calls[1][0];
        expect(retry.rejected).toEqual([{ name: 'Carbonara', reason: 'needs spaghetti' }]);
        expect(retry.avoid).toContain('chicken fried rice');
    });

    it('keeps recent, saved, dismissed and shown dishes out', async () => {
        prismaMock.meal.findMany.mockResolvedValue([{ name: 'Oyakodon' }] as never);
        prismaMock.recipe.findMany.mockResolvedValue([{ name: 'Arroz con Pollo' }] as never);
        prismaMock.mealIdeaDismissal.findMany.mockResolvedValue([{ name: 'paella' }] as never);
        generateIdeas.mockResolvedValue([
            ...threeIdeas,
            { ...friedRice, name: 'Paella' },
            { ...friedRice, name: 'Bibimbap' },
            { ...friedRice, name: 'Jambalaya' },
        ]);

        const { ideas } = await getIdeas(7, { exclude: ['Bibimbap'] });

        expect(ideas.map((i) => i.name)).toEqual(['Chicken fried rice', 'Jambalaya']);
        expect(generateIdeas.mock.calls[0][0].avoid).toEqual(
            expect.arrayContaining(['oyakodon', 'arroz con pollo', 'paella', 'bibimbap']),
        );
    });

    it('returns nothing without calling the model when nothing is in stock', async () => {
        prismaMock.pantryItem.findMany.mockResolvedValue([]);

        expect(await getIdeas(7, {})).toEqual({ ideas: [] });
        expect(generateIdeas).not.toHaveBeenCalled();
    });

    it('a dismissal is saved under its normalized name and clears the cached batch', async () => {
        generateIdeas.mockResolvedValue(threeIdeas);
        await getIdeas(7, {});

        await dismissIdea(7, '  Oyakodon ');
        await getIdeas(7, {});

        expect(prismaMock.mealIdeaDismissal.upsert).toHaveBeenCalledWith({
            create: { householdId: 7, name: 'oyakodon' },
            update: {},
            where: { householdId_name: { householdId: 7, name: 'oyakodon' } },
        });
        expect(generateIdeas).toHaveBeenCalledTimes(2);
    });
});
