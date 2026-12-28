// Which pantry item a recipe ingredient means, for the MCP tools' "what do I have"
// answers. A port of sous-web's src/lib/ingredientMatch.ts and the matching half of
// src/lib/recipeHelper.ts (the app matches client-side): keep the two in step, so
// the assistant and the app agree on what's missing.
//
// Word-aware matching by name: the last word (head noun) must be the same, every
// other word of the pantry item's name must appear in the ingredient, words compare
// without plurals and accents with one typo allowed in words of 5+ letters, and
// spacing is ignored when the words run together. A household's ingredient links
// come first.
import type { Ingredient, IngredientLink, PantryItem, SwapGroup } from '@prisma/client';

import { normalizeIngredientName } from '../services/ingredient-link';

export type IngredientMatch = {
    ingredient: Ingredient;
    pantryItem: null | PantryItem;
    /** What a swap group offers instead, when the ingredient itself isn't in stock. */
    swap: null | Swap;
    /** The line has no parsed item ("salt to taste") and no link: nothing to match. */
    unparsed: boolean;
    /** "Always have, don't track": counts as available. */
    untracked: boolean;
};

/** An ingredient used in place of the recipe's: a pantry item that's in stock, or one
 *  the household always has (no pantry item). */
export type Swap = { group: SwapGroup; name: string; pantryItem: null | PantryItem };

/** Required (not optional, parsed) ingredients, and how many are in stock, swapped or untracked. */
export function availability(matches: IngredientMatch[]): { have: number; need: number } {
    const required = matches.filter((m) => !m.ingredient.optional && !m.unparsed);
    return {
        have: required.filter((m) => m.untracked || m.swap || m.pantryItem?.isInStock).length,
        need: required.length,
    };
}

/** The pantry item that best matches an ingredient's name, if any. */
export function bestPantryMatch<T>(
    ingredient: string,
    items: T[],
    nameOf: (item: T) => string,
): null | T {
    let best: null | T = null;
    let bestRank = Infinity;
    for (const item of items) {
        const rank = matchRank(ingredient, nameOf(item));
        if (rank != null && rank < bestRank) {
            best = item;
            bestRank = rank;
        }
    }
    return best;
}

/** An ingredient's name for matching: its parsed item, else the whole line. */
export function ingredientKey(ingredient: Ingredient): string {
    return normalizeIngredientName(ingredient.item ?? ingredient.sentence);
}

/** Match each recipe ingredient to a pantry item: by the household's links, then by name.
 *  One that's not in stock is then swapped for another of its swap groups, if any is,
 *  unless the recipe turned that off (`noSwaps`). */
export function matchIngredientsToPantry(
    ingredients: Ingredient[],
    pantryItems: PantryItem[],
    links: IngredientLink[] = [],
    { groups = [], noSwaps = [] }: { groups?: SwapGroup[]; noSwaps?: string[] } = {},
): IngredientMatch[] {
    return matchByName(ingredients, pantryItems, links).map((m) => {
        if (m.untracked || m.unparsed || m.pantryItem?.isInStock) return m;
        const key = ingredientKey(m.ingredient);
        if (noSwaps.includes(key)) return m;
        const linkedTo = links.some((l) => l.name === key && l.pantryItemId === m.pantryItem?.id)
            ? m.pantryItem
            : null;
        const names = [m.ingredient.item ?? m.ingredient.sentence, linkedTo?.name ?? ''];
        return { ...m, swap: findSwap(names, groups, pantryItems, links) };
    });
}

/** How well a pantry item's name fits an ingredient's name: null for no match,
 *  else a rank where lower is better (exact, then the most specific item). */
export function matchRank(ingredient: string, pantryItem: string): null | number {
    const ing = nameWords(ingredient);
    const item = nameWords(pantryItem);
    if (ing.length === 0 || item.length === 0) return null;
    if (ing.join(' ') === item.join(' ')) return 0;
    if (ing.join('') === item.join('')) return 0.5;
    if (!sameWord(ing[ing.length - 1], item[item.length - 1])) return null;
    if (!item.every((w) => ing.some((i) => sameWord(i, w)))) return null;
    // Prefer the item that covers more of the ingredient's words
    // ("olive oil" over "oil" for "extra virgin olive oil").
    return 1 + (ing.length - item.length);
}

/** A name's words, minus anything in parentheses or after a comma
 *  ("eggs (large)", "chicken breast, boneless"). */
export function nameWords(name: string): string[] {
    const core = fold(name)
        .replace(/\([^)]*\)/g, ' ')
        .split(',')[0];
    return core
        .split(/[^a-z0-9]+/)
        .filter(Boolean)
        .map(singular);
}

/** True when the names are the same once case, spacing, accents and plurals
 *  are set aside: the one auto-match a "not in my pantry" choice still allows. */
export function sameName(a: string, b: string): boolean {
    const rank = matchRank(a, b);
    return rank != null && rank < 1;
}

function editDistance(a: string, b: string): number {
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
        const cur = [i];
        for (let j = 1; j <= b.length; j++) {
            cur[j] =
                a[i - 1] === b[j - 1]
                    ? prev[j - 1]
                    : 1 + Math.min(prev[j], cur[j - 1], prev[j - 1]);
        }
        prev = cur;
    }
    return prev[b.length];
}

/** The first ingredient of the names' swap groups that's in stock or always there, in
 *  the group's order; one that's running low only when nothing else is. Names compare
 *  exactly (but for plurals and spacing): "coconut milk" isn't swapped as "milk". */
function findSwap(
    names: string[],
    groups: SwapGroup[],
    pantryItems: PantryItem[],
    links: IngredientLink[],
): null | Swap {
    let low: null | Swap = null;
    for (const group of groups) {
        if (!group.items.some((i) => names.some((n) => sameName(n, i)))) continue;
        for (const name of group.items) {
            const link = links.find((l) => l.name === name);
            if (link && link.pantryItemId == null && !link.noMatch) {
                return { group, name, pantryItem: null };
            }
            const candidates = [
                pantryItems.find((p) => p.id === link?.pantryItemId),
                ...pantryItems.filter((p) => sameName(name, p.name)),
            ].filter((p) => p?.isInStock) as PantryItem[];
            const pantryItem = candidates.find((p) => !p.isLow) ?? candidates[0];
            if (!pantryItem) continue;
            const swap = { group, name: pantryItem.name, pantryItem };
            if (!pantryItem.isLow) return swap;
            low ??= swap;
        }
    }
    return low;
}

/** A name's comparable form: lowercase, no accents. */
function fold(s: string): string {
    return s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

function matchByName(
    ingredients: Ingredient[],
    pantryItems: PantryItem[],
    links: IngredientLink[],
): IngredientMatch[] {
    const byName = new Map(links.map((l) => [l.name, l]));
    return ingredients.map((ingredient) => {
        const link = byName.get(ingredientKey(ingredient)) ?? null;
        if (link && link.pantryItemId == null && !link.noMatch) {
            return { ingredient, pantryItem: null, swap: null, unparsed: false, untracked: true };
        }
        if (link) {
            // A link to an item that's since been deleted falls back to matching by name.
            const linked = pantryItems.find((p) => p.id === link.pantryItemId);
            if (linked)
                return {
                    ingredient,
                    pantryItem: linked,
                    swap: null,
                    unparsed: false,
                    untracked: false,
                };
        }
        const item = ingredient.item?.trim();
        let pantryItem: null | PantryItem = null;
        if (item) {
            // "Not in my pantry" rules out near matches, but an item by the
            // ingredient's own name still matches.
            pantryItem = link?.noMatch
                ? (pantryItems.find((p) => sameName(item, p.name)) ?? null)
                : bestPantryMatch(item, pantryItems, (p) => p.name);
        }
        return { ingredient, pantryItem, swap: null, unparsed: !item, untracked: false };
    });
}

function sameWord(a: string, b: string): boolean {
    if (a === b) return true;
    return Math.min(a.length, b.length) >= 5 && editDistance(a, b) <= 1;
}

/** "tomatoes" → "tomato", "berries" → "berry", "eggs" → "egg". The same rule
 *  runs on both sides, so it needn't be right for every word, only consistent. */
function singular(word: string): string {
    if (word.length <= 3) return word;
    if (word.endsWith('ies')) return `${word.slice(0, -3)}y`;
    if (/(oes|ches|shes|xes|sses)$/.test(word)) return word.slice(0, -2);
    if (word.endsWith('s') && !word.endsWith('ss') && !word.endsWith('us')) {
        return word.slice(0, -1);
    }
    return word;
}
