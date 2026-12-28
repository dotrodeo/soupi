// Swap group tools: see, create and edit the household's groups, and turn swaps off
// for one ingredient of one recipe.
import type { McpServer } from '@modelcontextprotocol/server';
import type { SwapGroup } from '@prisma/client';

import { z } from 'zod';

import prisma from '../../../prisma';
import { NotFoundError } from '../../middleware/errors';
import { SetRecipeSwapSchema, UpsertSwapGroupSchema } from '../../schemas';
import { normalizeIngredientName } from '../../services/ingredient-link';
import {
    deleteSwapGroup,
    listSwapGroups,
    setRecipeSwap,
    upsertSwapGroup,
} from '../../services/swap-group';
import {
    DESTRUCTIVE,
    householdId,
    mcpUserId,
    READ_ONLY,
    resolveHousehold,
    run,
    ToolError,
    WRITE,
} from '../context';
import { sameName } from '../pantry-match';

export function registerSwapTools(server: McpServer) {
    server.registerTool(
        'get_swap_groups',
        {
            annotations: READ_ONLY,
            description:
                'The household’s swap groups: ingredients it uses in place of each other, in order of ' +
                'preference. When a recipe’s ingredient isn’t in stock, the first of its group that is ' +
                'counts instead, in every recipe that hasn’t turned that off.',
            inputSchema: z.object({ householdId }),
            title: 'Get swap groups',
        },
        (args, ctx) =>
            run(async () => {
                const household = await resolveHousehold(mcpUserId(ctx), args.householdId);
                const groups = await listSwapGroups(household.id);
                return { groups: groups.map(summary), household };
            }),
    );

    server.registerTool(
        'save_swap_group',
        {
            annotations: WRITE,
            description:
                'Create a swap group, or edit one by passing its groupId. ingredients is the whole list: when ' +
                'editing, send every ingredient that should stay, since any left out are removed from the ' +
                'group. Check get_swap_groups first, and edit a group that already covers the ingredient ' +
                'rather than adding a second. Groups apply to all recipes, so confirm the list with the user ' +
                'and point out common allergens (e.g. peanut oil).',
            inputSchema: z.object({
                groupId: z
                    .number()
                    .int()
                    .positive()
                    .optional()
                    .describe('The group to edit, an id from get_swap_groups. Omit to create one.'),
                householdId,
                ingredients: UpsertSwapGroupSchema.shape.items
                    .optional()
                    .describe(
                        'At least two ingredient names, preferred first. Names must be the ones recipes and ' +
                            'the pantry use: "coconut milk" isn’t matched by "milk". Required for a new group.',
                    ),
                name: UpsertSwapGroupSchema.shape.name
                    .optional()
                    .describe(
                        'What to call the group, e.g. "Neutral oils". Required for a new group.',
                    ),
            }),
            title: 'Save swap group',
        },
        (args, ctx) =>
            run(async () => {
                const household = await resolveHousehold(mcpUserId(ctx), args.householdId);
                const { groupId } = args;
                const existing = groupId
                    ? (await listSwapGroups(household.id)).find((g) => g.id === groupId)
                    : undefined;
                if (groupId && !existing)
                    throw new NotFoundError(`No swap group ${groupId} in ${household.name}.`);
                if (existing && !args.name && !args.ingredients)
                    throw new ToolError('Nothing to change. Give a name or ingredients.');
                const items = args.ingredients ?? existing?.items;
                const name = args.name ?? existing?.name;
                if (!items || !name)
                    throw new ToolError('A new group needs a name and ingredients.');
                const group = await upsertSwapGroup(household.id, { id: groupId, items, name });
                return { created: !existing, group: summary(group), household };
            }),
    );

    server.registerTool(
        'delete_swap_group',
        {
            annotations: DESTRUCTIVE,
            description:
                'Delete a swap group: its ingredients no longer stand in for each other in any recipe. To ' +
                'drop one ingredient, edit the group with save_swap_group; to turn swaps off in one recipe, ' +
                'use set_recipe_swap. There is no undo, so confirm with the user first.',
            inputSchema: z.object({
                groupId: z.number().int().positive().describe('An id from get_swap_groups.'),
                householdId,
            }),
            title: 'Delete swap group',
        },
        (args, ctx) =>
            run(async () => {
                const household = await resolveHousehold(mcpUserId(ctx), args.householdId);
                const group = (await listSwapGroups(household.id)).find(
                    (g) => g.id === args.groupId,
                );
                if (!group)
                    throw new NotFoundError(`No swap group ${args.groupId} in ${household.name}.`);
                await deleteSwapGroup(household.id, group.id);
                return { deleted: summary(group), household };
            }),
    );

    server.registerTool(
        'set_recipe_swap',
        {
            annotations: WRITE,
            description:
                'Turn swaps off (allowed false) or back on (allowed true) for one ingredient of one recipe, ' +
                'e.g. when a cake really needs butter. The swap group and other recipes stay as they are. ' +
                'get_recipe shows which ingredients have swaps turned off (swapsOff).',
            inputSchema: z.object({
                allowed: z.boolean().describe('Whether swap groups may replace the ingredient.'),
                householdId,
                ingredient: SetRecipeSwapSchema.shape.name.describe(
                    'The recipe’s ingredient: its name ("butter") or its line from get_recipe.',
                ),
                recipeId: z.number().int().positive().describe('A recipe id from search_recipes.'),
            }),
            title: 'Set recipe swap',
        },
        (args, ctx) =>
            run(async () => {
                const household = await resolveHousehold(mcpUserId(ctx), args.householdId);
                const recipe = await prisma.recipe.findFirst({
                    include: {
                        ingredients: { orderBy: { id: 'asc' }, where: { deletedAt: null } },
                    },
                    where: { deletedAt: null, householdId: household.id, id: args.recipeId },
                });
                if (!recipe)
                    throw new NotFoundError(`No recipe ${args.recipeId} in ${household.name}.`);

                // The choice is stored by name, so a name the recipe doesn't use would do nothing.
                const wanted = normalizeIngredientName(args.ingredient);
                const nameOf = (i: { item: null | string; sentence: string }) =>
                    i.item ?? i.sentence;
                const ingredient =
                    recipe.ingredients.find((i) =>
                        [i.sentence, nameOf(i)].some((n) => normalizeIngredientName(n) === wanted),
                    ) ?? recipe.ingredients.find((i) => sameName(nameOf(i), args.ingredient));
                if (!ingredient) {
                    throw new ToolError(
                        `"${recipe.name}" has no ingredient "${args.ingredient}". It has: ` +
                            `${recipe.ingredients.map(nameOf).join(', ')}.`,
                    );
                }
                const { noSwaps } = await setRecipeSwap(household.id, recipe.id, {
                    allowed: args.allowed,
                    name: nameOf(ingredient),
                });
                return {
                    household,
                    ingredient: nameOf(ingredient),
                    recipe: { id: recipe.id, name: recipe.name },
                    swapsOffFor: noSwaps,
                };
            }),
    );
}

function summary(group: SwapGroup) {
    return { id: group.id, ingredients: group.items, name: group.name };
}
