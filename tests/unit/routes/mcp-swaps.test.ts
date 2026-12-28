import { beforeEach, describe, expect, it, vi } from 'vitest';

import { prismaMock } from '../../mocks/prisma';
import { useMcpServer } from '../mcp/harness';

// The MCP swap group tools, through the real swap-group service on a mocked Prisma.
vi.mock('../../../prisma/index', () => ({ default: prismaMock }));
vi.mock('../../../utils/sse', () => ({
    addClient: vi.fn(),
    broadcast: vi.fn(
        async (_hid: number, _type: unknown, _from: string, cb: () => Promise<unknown>) => cb(),
    ),
}));

const { call } = useMcpServer();

const oils = { id: 3, items: ['canola oil', 'peanut oil'], name: 'Oils' };

beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.user.findFirst.mockResolvedValue({
        defaultHouseholdId: 2,
        households: [{ id: 2, name: 'Home' }],
    } as never);
    prismaMock.swapGroup.findMany.mockResolvedValue([oils] as never);
});

describe('get_swap_groups', () => {
    it("lists the household's groups", async () => {
        const result = await call('get_swap_groups');
        expect(prismaMock.swapGroup.findMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: { householdId: 2 } }),
        );
        expect(result.structuredContent).toMatchObject({
            groups: [{ id: 3, ingredients: ['canola oil', 'peanut oil'], name: 'Oils' }],
        });
    });
});

describe('save_swap_group', () => {
    it('creates a group with normalized names', async () => {
        prismaMock.swapGroup.create.mockResolvedValue({ ...oils, id: 4 } as never);
        const result = await call('save_swap_group', {
            ingredients: ['Butter', 'Ghee '],
            name: 'Fats',
        });
        expect(prismaMock.swapGroup.create).toHaveBeenCalledWith({
            data: { householdId: 2, items: ['butter', 'ghee'], name: 'Fats' },
        });
        expect(result.structuredContent).toMatchObject({ created: true, group: { id: 4 } });
    });

    it('keeps the name when only the ingredients change, and the other way round', async () => {
        prismaMock.swapGroup.findFirst.mockResolvedValue({ id: 3 } as never);
        prismaMock.swapGroup.update.mockResolvedValue(oils as never);
        await call('save_swap_group', { groupId: 3, ingredients: ['canola oil', 'corn oil'] });
        expect(prismaMock.swapGroup.update).toHaveBeenLastCalledWith({
            data: { items: ['canola oil', 'corn oil'], name: 'Oils' },
            where: { householdId: 2, id: 3 },
        });
        await call('save_swap_group', { groupId: 3, name: 'Neutral oils' });
        expect(prismaMock.swapGroup.update).toHaveBeenLastCalledWith({
            data: { items: oils.items, name: 'Neutral oils' },
            where: { householdId: 2, id: 3 },
        });
    });

    it.each([
        ['a group that is not in the household', { groupId: 99, name: 'x' }],
        ['an edit that changes nothing', { groupId: 3 }],
        ['a new group without ingredients', { name: 'Fats' }],
        ['a group of one ingredient', { ingredients: ['butter', 'Butter'], name: 'Fats' }],
    ])('refuses %s', async (_what, args) => {
        const result = await call('save_swap_group', args);
        expect(result.isError).toBe(true);
        expect(prismaMock.swapGroup.create).not.toHaveBeenCalled();
        expect(prismaMock.swapGroup.update).not.toHaveBeenCalled();
    });
});

describe('set_recipe_swap', () => {
    beforeEach(() => {
        prismaMock.recipe.findFirst.mockResolvedValue({
            id: 1,
            ingredients: [
                { id: 1, item: 'Vegetable Oil', sentence: '2 tbsp Vegetable Oil' },
                { id: 2, item: 'eggs', sentence: '2 eggs' },
            ],
            name: 'Cake',
            noSwaps: [],
        } as never);
        prismaMock.recipe.update.mockResolvedValue({ noSwaps: ['vegetable oil'] } as never);
    });

    // Stored under the recipe's own name for it, which is what the matcher compares.
    it.each([
        ['vegetable oil', 'vegetable oil'],
        ['2 tbsp Vegetable Oil', 'vegetable oil'],
        ['egg', 'eggs'],
    ])('turns swaps off for "%s"', async (ingredient, stored) => {
        const result = await call('set_recipe_swap', { allowed: false, ingredient, recipeId: 1 });
        expect(result.isError).toBeFalsy();
        expect(prismaMock.recipe.update).toHaveBeenCalledWith(
            expect.objectContaining({
                data: { noSwaps: [stored] },
                where: { householdId: 2, id: 1 },
            }),
        );
    });

    it('refuses an ingredient the recipe does not have', async () => {
        const result = await call('set_recipe_swap', {
            allowed: false,
            ingredient: 'butter',
            recipeId: 1,
        });
        expect(result.isError).toBe(true);
        expect(JSON.stringify(result.content)).toContain('Vegetable Oil');
        expect(prismaMock.recipe.update).not.toHaveBeenCalled();
    });

    it('refuses a recipe that is not in the household', async () => {
        prismaMock.recipe.findFirst.mockResolvedValue(null);
        const result = await call('set_recipe_swap', {
            allowed: false,
            ingredient: 'eggs',
            recipeId: 9,
        });
        expect(result.isError).toBe(true);
        expect(prismaMock.recipe.findFirst).toHaveBeenCalledWith(
            expect.objectContaining({ where: { deletedAt: null, householdId: 2, id: 9 } }),
        );
        expect(prismaMock.recipe.update).not.toHaveBeenCalled();
    });
});
