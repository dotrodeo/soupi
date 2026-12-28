import { describe, expect, it, vi } from 'vitest';

import { prismaMock } from '../../mocks/prisma';

vi.mock('../../../prisma/index', () => ({ default: prismaMock }));
vi.mock('../../../utils/sse', () => ({
    addClient: vi.fn(),
    broadcast: vi.fn(
        async (_hid: number, _type: unknown, _from: string, cb: () => Promise<unknown>) => cb(),
    ),
}));

const { setRecipeSwap, uniqueNames, upsertSwapGroup } = await import(
    '../../../src/services/swap-group'
);
const { UpsertSwapGroupSchema } = await import('../../../src/schemas');

describe('UpsertSwapGroupSchema', () => {
    it('needs two different ingredients', () => {
        const parse = (items: string[]) =>
            UpsertSwapGroupSchema.safeParse({ items, name: 'oils' }).success;
        expect(parse(['peanut oil', 'canola oil'])).toBe(true);
        expect(parse(['peanut oil', ' Peanut  Oil'])).toBe(false);
        expect(parse(['peanut oil', ' '])).toBe(false);
    });
});

describe('upsertSwapGroup()', () => {
    it('normalizes names and drops repeats, keeping the order', () => {
        expect(uniqueNames(['Peanut  Oil', 'canola oil', 'peanut oil '])).toEqual([
            'peanut oil',
            'canola oil',
        ]);
    });

    it("refuses another household's group", async () => {
        prismaMock.swapGroup.findFirst.mockResolvedValue(null);
        await expect(upsertSwapGroup(7, { id: 3, items: ['a', 'b'], name: 'x' })).rejects.toThrow(
            'Swap group not found',
        );
        expect(prismaMock.swapGroup.update).not.toHaveBeenCalled();
    });
});

describe('setRecipeSwap()', () => {
    const noSwapsAfter = async (before: string[], allowed: boolean) => {
        prismaMock.recipe.findFirst.mockResolvedValue({ noSwaps: before } as never);
        await setRecipeSwap(7, 1, { allowed, name: ' Vegetable Oil' });
        return prismaMock.recipe.update.mock.lastCall?.[0].data.noSwaps;
    };

    it('adds the ingredient once, and removes it', async () => {
        expect(await noSwapsAfter(['egg'], false)).toEqual(['egg', 'vegetable oil']);
        expect(await noSwapsAfter(['egg', 'vegetable oil'], false)).toEqual([
            'egg',
            'vegetable oil',
        ]);
        expect(await noSwapsAfter(['egg', 'vegetable oil'], true)).toEqual(['egg']);
    });
});
