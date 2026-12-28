// Ingredient match tools: the household's saved fixes for which pantry item a recipe
// ingredient means (services/ingredient-link.ts).
import type { McpServer } from '@modelcontextprotocol/server';

import { z } from 'zod';

import prisma from '../../../prisma';
import {
    deleteLink,
    listLinks,
    normalizeIngredientName,
    upsertLink,
} from '../../services/ingredient-link';
import {
    householdId,
    mcpUserId,
    READ_ONLY,
    resolveHousehold,
    run,
    ToolError,
    WRITE,
} from '../context';
import { ingredientKey } from '../pantry-match';

export function registerIngredientMatchTools(server: McpServer) {
    server.registerTool(
        'get_ingredient_matches',
        {
            annotations: READ_ONLY,
            description:
                'The household’s saved ingredient matches: which pantry item an ingredient name means, or ' +
                'that it’s always_have (not tracked) or not_in_pantry. Ingredients without one match the ' +
                'pantry automatically by name; get_recipe shows the outcome for each ingredient.',
            inputSchema: z.object({ householdId }),
            title: 'Get ingredient matches',
        },
        (args, ctx) =>
            run(async () => {
                const household = await resolveHousehold(mcpUserId(ctx), args.householdId);
                const links = await prisma.ingredientLink.findMany({
                    include: { pantryItem: true },
                    orderBy: { name: 'asc' },
                    where: { householdId: household.id },
                });
                return {
                    household,
                    // A match to a deleted item no longer applies: the name matches automatically.
                    matches: links
                        .filter((l) => !l.pantryItem?.deletedAt)
                        .map((l) => ({
                            ingredient: l.name,
                            match: l.noMatch
                                ? 'not_in_pantry'
                                : l.pantryItem
                                  ? 'pantry_item'
                                  : 'always_have',
                            pantryItem: l.pantryItem
                                ? { id: l.pantryItem.id, name: l.pantryItem.name }
                                : null,
                        })),
                };
            }),
    );

    server.registerTool(
        'set_ingredient_match',
        {
            annotations: WRITE,
            description:
                'Fix how an ingredient matches the pantry, in every recipe that uses that name: to a pantry ' +
                'item (pantry_item with pantryItemId), as always_have (e.g. water: counts as available, never ' +
                'tracked), as not_in_pantry (stops a wrong automatic match), or back to automatic matching by ' +
                'name. Returns the recipes that use the ingredient; if there are none, the name is probably ' +
                'not the one the recipe uses. To let one ingredient stand in for another, use save_swap_group.',
            inputSchema: z.object({
                householdId,
                ingredient: z
                    .string()
                    .trim()
                    .min(1)
                    .max(100)
                    .describe('The ingredient’s name from get_recipe, e.g. "scallions".'),
                match: z.enum(['pantry_item', 'always_have', 'not_in_pantry', 'automatic']),
                pantryItemId: z
                    .number()
                    .int()
                    .positive()
                    .optional()
                    .describe('An id from get_pantry. Only with match pantry_item.'),
            }),
            title: 'Set ingredient match',
        },
        (args, ctx) =>
            run(async () => {
                if ((args.match === 'pantry_item') !== (args.pantryItemId !== undefined))
                    throw new ToolError(
                        'Give pantryItemId with match pantry_item, and only with that.',
                    );
                const household = await resolveHousehold(mcpUserId(ctx), args.householdId);
                const name = normalizeIngredientName(args.ingredient);
                if (args.match === 'automatic') {
                    const link = (await listLinks(household.id)).find((l) => l.name === name);
                    if (link) await deleteLink(household.id, link.id);
                } else {
                    // upsertLink refuses a pantry item that isn't this household's.
                    await upsertLink(household.id, {
                        name,
                        noMatch: args.match === 'not_in_pantry',
                        pantryItemId: args.pantryItemId ?? null,
                    });
                }
                return {
                    household,
                    ingredient: name,
                    match: args.match,
                    pantryItemId: args.pantryItemId ?? null,
                    usedByRecipes: await recipesUsing(household.id, name),
                };
            }),
    );
}

/** The live recipes with an ingredient of this (normalized) name. */
async function recipesUsing(householdId: number, name: string) {
    const recipes = await prisma.recipe.findMany({
        include: { ingredients: { where: { deletedAt: null } } },
        orderBy: { name: 'asc' },
        where: { deletedAt: null, householdId },
    });
    return recipes
        .filter((r) => r.ingredients.some((i) => ingredientKey(i) === name))
        .map((r) => ({ id: r.id, name: r.name }));
}
