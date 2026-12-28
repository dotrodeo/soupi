import type { Ingredient, IngredientLink, PantryItem, SwapGroup } from '@prisma/client';

import { describe, expect, it } from 'vitest';

import {
    availability,
    bestPantryMatch,
    matchIngredientsToPantry,
    sameName,
} from '../../../src/mcp/pantry-match';

const item = (id: number, name: string, extra: Partial<PantryItem> = {}) =>
    ({ id, isInStock: true, isLow: false, name, ...extra }) as PantryItem;
const ing = (id: number, sentence: string, itemName: null | string, optional = false) =>
    ({ id, item: itemName, optional, sentence }) as Ingredient;
const link = (name: string, extra: Partial<IngredientLink>) =>
    ({ name, noMatch: false, pantryItemId: null, ...extra }) as IngredientLink;

const pick = (ingredient: string, names: string[]) => bestPantryMatch(ingredient, names, (n) => n);

describe('bestPantryMatch (port of sous-web ingredientMatch)', () => {
    it('needs the same head noun', () => {
        expect(pick('tomato sauce', ['tomato paste'])).toBeNull();
        expect(pick('soy sauce', ['hot sauce'])).toBeNull();
        expect(pick('lime juice', ['lemon juice'])).toBeNull();
    });

    it('needs every word of the item in the ingredient', () => {
        expect(pick('green onion', ['red onion'])).toBeNull();
        expect(pick('boneless skinless chicken thighs', ['chicken thighs'])).toBe('chicken thighs');
    });

    it('ignores plurals, accents, spacing and one typo', () => {
        expect(pick('tomatoes', ['tomato'])).toBe('tomato');
        expect(pick('jalapeño', ['jalapeno'])).toBe('jalapeno');
        expect(pick('corn starch', ['cornstarch'])).toBe('cornstarch');
        expect(pick('worchestershire sauce', ['worcestershire sauce'])).toBe(
            'worcestershire sauce',
        );
    });

    it('prefers the most specific item', () => {
        expect(pick('extra virgin olive oil', ['oil', 'olive oil'])).toBe('olive oil');
    });

    it('sameName allows only the same name', () => {
        expect(sameName('Eggs', 'egg')).toBe(true);
        expect(sameName('large eggs', 'eggs')).toBe(false);
    });
});

describe('matchIngredientsToPantry', () => {
    const pantry = [
        item(1, 'green onions'),
        item(2, 'tomato paste'),
        item(3, 'butter', { isInStock: false }),
    ];

    it('uses links first, then names', () => {
        const matches = matchIngredientsToPantry(
            [
                ing(10, '2 scallions', 'scallions'),
                ing(11, 'water', 'water'),
                ing(12, '1 cup tomato sauce', 'tomato sauce'),
                ing(13, '2 tbsp butter', 'butter'),
                ing(14, 'salt to taste', null),
            ],
            pantry,
            [
                link('scallions', { pantryItemId: 1 }),
                link('water', {}),
                link('tomato sauce', { noMatch: true }),
            ],
        );
        expect(matches.map((m) => [m.pantryItem?.id ?? null, m.untracked, m.unparsed])).toEqual([
            [1, false, false],
            [null, true, false],
            [null, false, false],
            [3, false, false],
            [null, false, true],
        ]);
    });

    it('counts required, parsed ingredients that are in stock or untracked', () => {
        const matches = matchIngredientsToPantry(
            [
                ing(10, 'green onions', 'green onions'),
                ing(11, 'water', 'water'),
                ing(12, 'butter', 'butter'),
                ing(13, 'parsley, optional', 'parsley', true),
                ing(14, 'salt to taste', null),
            ],
            pantry,
            [link('water', {})],
        );
        expect(availability(matches)).toEqual({ have: 2, need: 3 });
    });
});

describe('swap groups', () => {
    const oils = {
        id: 1,
        items: ['vegetable oil', 'canola oil', 'light olive oil', 'peanut oil'],
        name: 'neutral oils',
    } as SwapGroup;
    const out = { isInStock: false };
    const swapFor = (
        name: string,
        pantry: PantryItem[],
        {
            group = oils,
            links = [],
            noSwaps = [],
        }: { group?: SwapGroup; links?: IngredientLink[]; noSwaps?: string[] } = {},
    ) => {
        const matches = matchIngredientsToPantry([ing(1, `1 cup ${name}`, name)], pantry, links, {
            groups: [group],
            noSwaps,
        });
        return { ...availability(matches), swap: matches[0].swap?.name ?? null };
    };

    it('uses another ingredient of the group, and counts the recipe as ready', () => {
        expect(swapFor('vegetable oil', [item(1, 'Peanut Oil')])).toEqual({
            have: 1,
            need: 1,
            swap: 'Peanut Oil',
        });
        expect(
            swapFor('vegetable oil', [item(1, 'vegetable oil', out), item(2, 'peanut oil')]).swap,
        ).toBe('peanut oil');
    });

    it('leaves an ingredient that is in stock alone, even when low', () => {
        const pantry = [item(1, 'vegetable oil', { isLow: true }), item(2, 'peanut oil')];
        expect(swapFor('vegetable oil', pantry)).toEqual({ have: 1, need: 1, swap: null });
    });

    it('needs the swap in stock', () => {
        expect(swapFor('vegetable oil', [item(1, 'peanut oil', out)])).toEqual({
            have: 0,
            need: 1,
            swap: null,
        });
    });

    it("goes by the group's order, with low items last", () => {
        const pantry = [item(1, 'peanut oil'), item(2, 'canola oil')];
        expect(swapFor('vegetable oil', pantry).swap).toBe('canola oil');
        pantry[1].isLow = true;
        expect(swapFor('vegetable oil', pantry).swap).toBe('peanut oil');
        expect(swapFor('vegetable oil', [pantry[1]]).swap).toBe('canola oil');
    });

    it('matches names exactly on both sides', () => {
        expect(swapFor('vegetable oil', [item(1, 'extra virgin olive oil')]).swap).toBeNull();
        expect(swapFor('extra virgin olive oil', [item(1, 'peanut oil')]).swap).toBeNull();
        const milks = { ...oils, items: ['milk', 'oat milk'] };
        expect(swapFor('coconut milk', [item(1, 'oat milk')], { group: milks }).swap).toBeNull();
    });

    it("follows the household's ingredient links", () => {
        const crisco = item(1, 'Crisco');
        const links = [link('canola oil', { pantryItemId: 1 })];
        expect(swapFor('vegetable oil', [crisco], { links }).swap).toBe('Crisco');
        expect(swapFor('vegetable oil', [], { links: [link('canola oil', {})] }).swap).toBe(
            'canola oil',
        );
        // The recipe's "cooking oil" is linked to vegetable oil, which has swaps.
        expect(
            swapFor('cooking oil', [item(1, 'vegetable oil', out), item(2, 'peanut oil')], {
                links: [link('cooking oil', { pantryItemId: 1 })],
            }).swap,
        ).toBe('peanut oil');
        // "Not in my pantry" rules out near matches, not the household's own swaps.
        expect(
            swapFor('vegetable oil', [item(2, 'peanut oil')], {
                links: [link('vegetable oil', { noMatch: true })],
            }).swap,
        ).toBe('peanut oil');
    });

    it('can be off for an ingredient of a recipe', () => {
        expect(
            swapFor('Vegetable Oil', [item(1, 'peanut oil')], { noSwaps: ['vegetable oil'] }),
        ).toEqual({ have: 0, need: 1, swap: null });
    });
});
