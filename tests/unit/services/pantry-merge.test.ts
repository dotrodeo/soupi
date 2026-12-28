import { describe, expect, it } from 'vitest';

import { combineItems } from '../../../src/services/pantry-merge';
import { mockPantryItem } from '../../fixtures/pantry';
import '../../mocks/prisma';

// The writes run against a real Postgres in tests/integration/pantry-merge.test.ts.
const item = (patch: object) => ({
    ...mockPantryItem,
    categoryId: null,
    expiresAt: null,
    isFavorite: false,
    isInShoppingList: false,
    isInStock: false,
    isLow: false,
    purchasedAt: null,
    quantity: null,
    ...patch,
});
const day = (d: number) => new Date(Date.UTC(2026, 11, d, 12));

describe('combineItems()', () => {
    it('keeps what any of the items has: stock, list, favorite, category', () => {
        expect(
            combineItems(item({}), [
                item({ isFavorite: true, isInStock: true }),
                item({ categoryId: 4, isInShoppingList: true }),
            ]),
        ).toMatchObject({
            categoryId: 4,
            isFavorite: true,
            isInShoppingList: true,
            isInStock: true,
        });
    });

    it('is low only when every in-stock item is', () => {
        const low = item({ isInStock: true, isLow: true });
        expect(combineItems(low, [item({})]).isLow).toBe(true);
        expect(combineItems(low, [item({ isInStock: true })]).isLow).toBe(false);
    });

    it('takes quantity and dates from what is in stock', () => {
        const keep = item({ expiresAt: day(1), purchasedAt: day(9), quantity: 'old' });
        const others = [
            item({ expiresAt: day(20), isInStock: true, purchasedAt: day(2), quantity: '2 cans' }),
            item({ expiresAt: day(15), isInStock: true, purchasedAt: day(3) }),
        ];
        expect(combineItems(keep, others)).toMatchObject({
            expiresAt: day(15),
            purchasedAt: day(3),
            quantity: '2 cans',
        });
        expect(combineItems({ ...keep, isInStock: true }, others).quantity).toBe('old');
    });
});
