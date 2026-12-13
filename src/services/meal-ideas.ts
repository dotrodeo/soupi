// Meal ideas from the pantry (sous-web). The model proposes real dishes; this file
// decides which ones hold up: every required ingredient must be an in-stock pantry
// item of this household or a staple, so an idea never needs a trip to the store.
import { createHash } from 'node:crypto';

import prisma from '../../prisma';
import { normalizeIngredientName } from './ingredient-link';
import { generateIdeas, type PromptInput, type RawIdea } from './meal-ideas-ai';

/** Assumed in every kitchen, on top of the household's "always have" links. The
 *  model sees the first name of each; the others are how recipes write it. */
const BASICS: string[][] = [
    ['salt', 'kosher salt', 'sea salt', 'table salt', 'flaky salt', 'fine salt'],
    [
        'black pepper',
        'pepper',
        'ground black pepper',
        'freshly ground black pepper',
        'ground pepper',
        'white pepper',
        'black peppercorns',
        'salt and pepper',
    ],
    [
        'cooking oil',
        'oil',
        'vegetable oil',
        'olive oil',
        'extra virgin olive oil',
        'canola oil',
        'neutral oil',
    ],
    ['water', 'cold water', 'hot water', 'warm water', 'boiling water', 'ice water', 'ice'],
    ['sugar', 'granulated sugar', 'white sugar'],
    ['all-purpose flour', 'flour', 'plain flour'],
];
export const BASIC_STAPLES = BASICS.map((names) => names[0]);
const BASIC_NAMES = BASICS.flat();

/** How many candidates to ask for; the checks usually drop a few. */
const CANDIDATES = 8;
/** Fewer survivors than this and we ask once more. */
const ENOUGH = 3;
/** A batch is cached this long, so reopening the sheet doesn't spend a call. */
const CACHE_MS = 30 * 60 * 1000;
const CACHE_MAX = 200;
/** Days of recent meals and recipes to keep out of the ideas. */
const RECENT_DAYS = 14;
/** Items expiring within this many days are "use soon", when the steer asks. */
const SOON_DAYS = 5;

export interface MealIdea {
    course: 'main' | 'side';
    cuisine: string;
    description: string;
    minutes: number;
    /** Optional extras the household doesn't have: candidates for the list. */
    missingOptional: string[];
    name: string;
    staples: string[];
    /** Pantry items the dish uses (ids of this household's in-stock items). */
    uses: { name: string; optional: boolean; pantryItemId: number }[];
}

export interface MealIdeasRequest {
    exclude?: string[];
    steer?: string;
}

interface PantryEntry {
    category: null | string;
    expiresAt: Date | null;
    id: number;
    name: string;
}

const cache = new Map<string, { at: number; ideas: MealIdea[] }>();

/**
 * The realism checks: drops a candidate that needs a required ingredient the
 * household doesn't have, cites a pantry item that isn't this household's or
 * isn't in stock, uses too few pantry items (two for a main, one for a side), or
 * repeats a dish to avoid.
 * Exported for tests.
 */
export function checkIdeas(
    candidates: RawIdea[],
    pantry: { id: number; name: string }[],
    staples: string[],
    avoid: Set<string>,
): { ideas: MealIdea[]; rejected: { name: string; reason: string }[] } {
    const items = new Map(pantry.map((item) => [item.id, item]));
    const seen = new Set<string>(avoid);
    const ideas: MealIdea[] = [];
    const rejected: { name: string; reason: string }[] = [];

    for (const candidate of candidates) {
        const name = candidate.name.trim();
        const key = normalizeIngredientName(name);
        if (!key || seen.has(key)) continue;

        const uses = new Map<number, MealIdea['uses'][number]>();
        const usedStaples: string[] = [];
        const missingOptional: string[] = [];
        const missingRequired: string[] = [];

        for (const ingredient of candidate.ingredients) {
            const item =
                ingredient.source === 'pantry' && ingredient.pantryItemId !== null
                    ? items.get(ingredient.pantryItemId)
                    : undefined;
            if (item) {
                const existing = uses.get(item.id);
                uses.set(item.id, {
                    name: item.name,
                    optional: (existing?.optional ?? true) && ingredient.optional,
                    pantryItemId: item.id,
                });
            } else if (ingredient.source !== 'missing' && isStaple(ingredient.name, staples)) {
                usedStaples.push(ingredient.name.trim());
            } else if (ingredient.optional) {
                missingOptional.push(ingredient.name.trim());
            } else {
                missingRequired.push(ingredient.name.trim());
            }
        }

        if (missingRequired.length) {
            rejected.push({ name, reason: `needs ${missingRequired.join(', ')}` });
            continue;
        }
        const fewest = candidate.course === 'side' ? 1 : 2;
        if (uses.size < fewest) {
            rejected.push({
                name,
                reason: fewest === 1 ? 'uses no pantry items' : 'uses fewer than two pantry items',
            });
            continue;
        }
        seen.add(key);
        ideas.push({
            course: candidate.course,
            cuisine: candidate.cuisine.trim(),
            description: candidate.description.trim(),
            minutes: Math.max(1, Math.round(candidate.minutes)),
            missingOptional,
            name,
            staples: usedStaples,
            uses: [...uses.values()],
        });
    }
    return { ideas, rejected };
}

/** Clears the cache (tests). */
export function clearCache(): void {
    cache.clear();
}

/** Keeps a dish out of later ideas for this household. */
export async function dismissIdea(householdId: number, name: string): Promise<void> {
    const key = normalizeIngredientName(name);
    await prisma.mealIdeaDismissal.upsert({
        create: { householdId, name: key },
        update: {},
        where: { householdId_name: { householdId, name: key } },
    });
    for (const k of cache.keys()) if (k.startsWith(`${householdId}:`)) cache.delete(k);
}

export async function getIdeas(
    householdId: number,
    { exclude = [], steer }: MealIdeasRequest,
): Promise<{ ideas: MealIdea[] }> {
    const steerText = steer?.trim() || null;
    const pantry = await inStockPantry(householdId);
    if (pantry.length === 0) return { ideas: [] };

    const key = cacheKey(householdId, pantry, steerText, exclude);
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return { ideas: hit.ideas };

    const [staples, avoid] = await Promise.all([
        staplesFor(householdId),
        avoidFor(householdId, exclude),
    ]);
    const useSoon = steerText !== null && /expir|use up|going bad|soon|leftover/i.test(steerText);
    const input: PromptInput = {
        avoid: [...avoid],
        count: CANDIDATES,
        pantry: pantry.map((item) => ({
            category: item.category,
            id: item.id,
            name: item.name,
            useSoon: useSoon && isSoon(item.expiresAt),
        })),
        rejected: [],
        staples,
        steer: steerText,
    };

    let { ideas, rejected } = checkIdeas(await generateIdeas(input), pantry, staples, avoid);
    if (ideas.length < ENOUGH) {
        const kept = new Set(ideas.map((idea) => normalizeIngredientName(idea.name)));
        const retry = checkIdeas(
            await generateIdeas({ ...input, avoid: [...avoid, ...kept], rejected }),
            pantry,
            staples,
            new Set([...avoid, ...kept]),
        );
        ideas = [...ideas, ...retry.ideas];
        rejected = retry.rejected;
    }

    remember(key, ideas);
    return { ideas };
}

/** Whether an ingredient is a staple: one of the basics as recipes write them
 *  ("kosher salt", "olive oil", but not "bell pepper" or "sesame oil"), or one of
 *  the household's "always have" names. Exported for tests. */
export function isStaple(ingredient: string, staples: string[]): boolean {
    const name = normalizeIngredientName(ingredient.replace(/,?\s*(to taste|as needed)$/i, ''));
    return [...BASIC_NAMES, ...staples]
        .map(normalizeIngredientName)
        .some((staple) => name === staple || name === `${staple}s`);
}

/** Dishes to keep out: recent meals and recipes, saved recipes, dismissed ideas
 *  and the ones the client already shows. Normalized names. */
async function avoidFor(householdId: number, exclude: string[]): Promise<Set<string>> {
    const since = new Date(Date.now() - RECENT_DAYS * 24 * 60 * 60 * 1000);
    const [meals, recipes, dismissed] = await Promise.all([
        prisma.meal.findMany({
            select: { name: true },
            where: { deletedAt: null, householdId, updatedAt: { gte: since } },
        }),
        prisma.recipe.findMany({
            orderBy: { updatedAt: 'desc' },
            select: { name: true },
            take: 100,
            where: { deletedAt: null, householdId },
        }),
        prisma.mealIdeaDismissal.findMany({ select: { name: true }, where: { householdId } }),
    ]);
    return new Set(
        [...meals, ...recipes, ...dismissed]
            .map((row) => row.name)
            .concat(exclude)
            .map(normalizeIngredientName)
            .filter(Boolean),
    );
}

function cacheKey(
    householdId: number,
    pantry: PantryEntry[],
    steer: null | string,
    exclude: string[],
): string {
    const hash = createHash('sha256')
        .update(JSON.stringify([pantry.map((item) => item.id).sort(), steer, [...exclude].sort()]))
        .digest('hex');
    return `${householdId}:${hash}`;
}

/** In-stock food items of this household (low counts as in stock). */
async function inStockPantry(householdId: number): Promise<PantryEntry[]> {
    const rows = await prisma.pantryItem.findMany({
        select: {
            category: { select: { isNonFood: true, name: true } },
            expiresAt: true,
            id: true,
            name: true,
        },
        where: {
            deletedAt: null,
            isInStock: true,
            pantry: { deletedAt: null, householdId },
        },
    });
    return rows
        .filter((row) => !row.category?.isNonFood)
        .map((row) => ({
            category: row.category?.name ?? null,
            expiresAt: row.expiresAt,
            id: row.id,
            name: row.name,
        }));
}

function isSoon(expiresAt: Date | null): boolean {
    return !!expiresAt && expiresAt.getTime() - Date.now() < SOON_DAYS * 24 * 60 * 60 * 1000;
}

function remember(key: string, ideas: MealIdea[]): void {
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
    cache.set(key, { at: Date.now(), ideas });
}

/** The basics plus the household's "always have" ingredients. */
async function staplesFor(householdId: number): Promise<string[]> {
    const links = await prisma.ingredientLink.findMany({
        select: { name: true },
        where: { householdId, noMatch: false, pantryItemId: null },
    });
    return [...new Set([...BASIC_STAPLES, ...links.map((link) => link.name)])];
}
