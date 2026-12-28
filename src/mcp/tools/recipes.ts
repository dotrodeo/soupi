// Recipe tools: search the household's recipes, and read one with what's in the pantry.
import type { McpServer } from '@modelcontextprotocol/server';

import { z } from 'zod';

import prisma from '../../../prisma';
import { NotFoundError } from '../../middleware/errors';
import { listSwapGroups } from '../../services/swap-group';
import { householdId, mcpUserId, READ_ONLY, resolveHousehold, run } from '../context';
import {
    availability,
    ingredientKey,
    type IngredientMatch,
    matchIngredientsToPantry,
} from '../pantry-match';

export function registerRecipeTools(server: McpServer) {
    server.registerTool(
        'search_recipes',
        {
            annotations: READ_ONLY,
            description:
                'Search the household’s saved recipes by name, tag or ingredient. Each result says how many ' +
                'required ingredients are in the pantry (have/need, counting the household’s own swaps), so canMakeNow finds what can be cooked ' +
                'right now. Use get_recipe for ingredients and steps.',
            inputSchema: z.object({
                canMakeNow: z
                    .boolean()
                    .optional()
                    .describe('Only recipes whose required ingredients are all in stock.'),
                householdId,
                ingredient: z
                    .string()
                    .optional()
                    .describe('Only recipes using this ingredient, e.g. "chicken".'),
                limit: z
                    .number()
                    .int()
                    .min(1)
                    .max(200)
                    .optional()
                    .describe('Most results to return. Default 50.'),
                query: z.string().optional().describe('Words in the recipe name.'),
                tag: z.string().optional().describe('A recipe tag, e.g. "dinner".'),
            }),
            title: 'Search recipes',
        },
        (args, ctx) =>
            run(async () => {
                const household = await resolveHousehold(mcpUserId(ctx), args.householdId);
                const [recipes, { groups, links, pantryItems }] = await Promise.all([
                    prisma.recipe.findMany({
                        include: {
                            ingredients: { orderBy: { id: 'asc' }, where: { deletedAt: null } },
                            tags: true,
                        },
                        orderBy: { name: 'asc' },
                        where: { deletedAt: null, householdId: household.id },
                    }),
                    pantryContext(household.id),
                ]);
                const contains = (text: null | string | undefined, needle?: string) =>
                    !needle || (text ?? '').toLowerCase().includes(needle.trim().toLowerCase());

                const results = recipes
                    .filter((r) => contains(r.name, args.query))
                    .filter((r) => !args.tag || r.tags.some((t) => contains(t.name, args.tag)))
                    .filter(
                        (r) =>
                            !args.ingredient ||
                            r.ingredients.some((i) =>
                                contains(i.item ?? i.sentence, args.ingredient),
                            ),
                    )
                    .map((r) => {
                        const { have, need } = availability(
                            matchIngredientsToPantry(r.ingredients, pantryItems, links, {
                                groups,
                                noSwaps: r.noSwaps,
                            }),
                        );
                        return {
                            canMakeNow: have === need,
                            have,
                            id: r.id,
                            lastMade: r.lastMade?.toISOString() ?? null,
                            name: r.name,
                            need,
                            rating: r.rating,
                            tags: r.tags.map((t) => t.name),
                            timesMade: r.timesMade,
                        };
                    })
                    .filter((r) => !args.canMakeNow || r.canMakeNow);

                return {
                    household,
                    recipes: results.slice(0, args.limit ?? 50),
                    total: results.length,
                };
            }),
    );

    server.registerTool(
        'get_recipe',
        {
            annotations: READ_ONLY,
            description:
                'One recipe in full: ingredients (each with its pantry status), steps, notes, times, servings, ' +
                'source and tags. Pantry status is in_stock, low, out_of_stock (a pantry item, not in stock), ' +
                'always_have (never tracked), not_in_pantry (no matching item) or unparsed ("salt to taste"). useInstead names something the ' +
                'household has and swaps for that ingredient (its swap groups); it counts as in the pantry, so ' +
                'say which swap to use, and check it suits any allergies. swapsOff means this recipe doesn’t allow ' +
                'swaps for that ingredient (set_recipe_swap). If an ingredient matches the wrong pantry item, fix it with ' +
                'set_ingredient_match, using its name.',
            inputSchema: z.object({
                householdId,
                recipeId: z.number().int().positive().describe('A recipe id from search_recipes.'),
            }),
            title: 'Get recipe',
        },
        (args, ctx) =>
            run(async () => {
                const household = await resolveHousehold(mcpUserId(ctx), args.householdId);
                const recipe = await prisma.recipe.findFirst({
                    include: {
                        ingredients: { orderBy: { id: 'asc' }, where: { deletedAt: null } },
                        tags: { orderBy: { id: 'asc' } },
                    },
                    where: { deletedAt: null, householdId: household.id, id: args.recipeId },
                });
                if (!recipe)
                    throw new NotFoundError(`No recipe ${args.recipeId} in ${household.name}.`);

                const { groups, links, pantryItems } = await pantryContext(household.id);
                const matches = matchIngredientsToPantry(recipe.ingredients, pantryItems, links, {
                    groups,
                    noSwaps: recipe.noSwaps,
                });
                const { have, need } = availability(matches);
                return {
                    cookTime: recipe.cookTime,
                    have,
                    household,
                    id: recipe.id,
                    ingredients: matches.map((m) => ({
                        line: m.ingredient.sentence,
                        name: ingredientKey(m.ingredient),
                        optional: m.ingredient.optional,
                        pantryItem: m.pantryItem
                            ? { id: m.pantryItem.id, name: m.pantryItem.name }
                            : null,
                        status: ingredientStatus(m),
                        swapsOff: recipe.noSwaps.includes(ingredientKey(m.ingredient)),
                        useInstead: m.swap
                            ? {
                                  low: m.swap.pantryItem?.isLow ?? false,
                                  name: m.swap.name,
                                  pantryItemId: m.swap.pantryItem?.id ?? null,
                              }
                            : null,
                    })),
                    instructions: Array.isArray(recipe.instructions) ? recipe.instructions : [],
                    lastMade: recipe.lastMade?.toISOString() ?? null,
                    name: recipe.name,
                    need,
                    notes: recipe.notes,
                    prepTime: recipe.prepTime,
                    rating: recipe.rating,
                    servings: recipe.servings,
                    source: recipe.source,
                    tags: recipe.tags.map((t) => t.name),
                    timesMade: recipe.timesMade,
                };
            }),
    );
}

function ingredientStatus(m: IngredientMatch): string {
    if (m.untracked) return 'always_have';
    if (m.pantryItem) {
        if (!m.pantryItem.isInStock) return 'out_of_stock';
        return m.pantryItem.isLow ? 'low' : 'in_stock';
    }
    return m.unparsed ? 'unparsed' : 'not_in_pantry';
}

/** The pantry items, ingredient links and swap groups a household's recipes are matched against. */
async function pantryContext(householdId: number) {
    const [pantryItems, links, groups] = await Promise.all([
        prisma.pantryItem.findMany({
            where: { deletedAt: null, pantry: { deletedAt: null, householdId } },
        }),
        prisma.ingredientLink.findMany({ where: { householdId } }),
        listSwapGroups(householdId),
    ]);
    return { groups, links, pantryItems };
}
