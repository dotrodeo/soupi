import type { Ingredient, IngredientLink, PantryItem } from '@prisma/client';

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
