// Tools that change or delete a saved recipe. Tags have their own tool (tags.ts).
import type { McpServer } from '@modelcontextprotocol/server';

import he from 'he';
import { z } from 'zod';

import prisma from '../../../prisma';
import { NotFoundError } from '../../middleware/errors';
import { deleteRecipe, upsertRecipe } from '../../services/recipe';
import {
    dayKey,
    DESTRUCTIVE,
    householdId,
    mcpUserId,
    resolveHousehold,
    run,
    ToolError,
    WRITE,
} from '../context';

const text = (max: number) => z.string().trim().min(1).max(max);
const recipeId = z.number().int().positive().describe('A recipe id from search_recipes.');

export function registerRecipeEditTools(server: McpServer) {
    server.registerTool(
        'update_recipe',
        {
            annotations: WRITE,
            description:
                'Edit a saved recipe. Only the fields given change. ingredients and instructions are whole ' +
                'lists that replace the current ones, so read the recipe with get_recipe first and send back ' +
                'every line that should stay. There is no undo, so confirm the change with the user. For tags ' +
                'use update_recipe_tags; to add a note after cooking, use mark_made.',
            inputSchema: z.object({
                cookTime: text(50)
                    .nullable()
                    .optional()
                    .describe('e.g. "25 min", or null to clear.'),
                householdId,
                ingredients: z
                    .array(
                        z.object({
                            line: text(500).describe(
                                'One ingredient line, e.g. "1 lb chicken thighs, diced".',
                            ),
                            optional: z
                                .boolean()
                                .optional()
                                .describe('Left out, an unchanged line keeps its current setting.'),
                        }),
                    )
                    .min(1)
                    .max(200)
                    .optional()
                    .describe('Every ingredient line, in order.'),
                instructions: z
                    .array(text(5000))
                    .min(1)
                    .max(200)
                    .optional()
                    .describe('Every step, in order.'),
                name: text(200).optional(),
                notes: z
                    .string()
                    .trim()
                    .max(10000)
                    .nullable()
                    .optional()
                    .describe('Replaces the current notes; null clears them.'),
                prepTime: text(50).nullable().optional().describe('null clears it.'),
                recipeId,
                servings: text(50).nullable().optional().describe('null clears it.'),
                source: z
                    .string()
                    .url()
                    .max(2000)
                    .nullable()
                    .optional()
                    .describe('The web page it came from; null clears it.'),
            }),
            title: 'Update recipe',
        },
        (args, ctx) =>
            run(async () => {
                const { householdId, ingredients, recipeId, ...fields } = args;
                if (!ingredients && Object.values(fields).every((v) => v === undefined))
                    throw new ToolError('Nothing to change. Give at least one field to edit.');
                const household = await resolveHousehold(mcpUserId(ctx), householdId);
                const existing = await findRecipe(household, recipeId);
                // Compared as get_recipe shows them, with HTML entities decoded (run()).
                const wasOptional = new Map(
                    existing.ingredients.map((i) => [he.decode(i.sentence).trim(), i.optional]),
                );
                const recipe = await upsertRecipe(household.id, {
                    ...fields,
                    ...(fields.notes !== undefined && { notes: fields.notes || null }),
                    id: existing.id,
                    ...(ingredients && {
                        ingredients: ingredients.map((i) => ({
                            optional: i.optional ?? wasOptional.get(i.line),
                            sentence: i.line,
                        })),
                    }),
                });
                return {
                    household,
                    recipe: {
                        cookTime: recipe.cookTime,
                        id: recipe.id,
                        ingredients: [...recipe.ingredients]
                            .sort((a, b) => a.id - b.id)
                            .map((i) => ({ line: i.sentence, optional: i.optional })),
                        instructions: recipe.instructions,
                        name: recipe.name,
                        notes: recipe.notes,
                        prepTime: recipe.prepTime,
                        servings: recipe.servings,
                        source: recipe.source,
                    },
                };
            }),
    );

    server.registerTool(
        'delete_recipe',
        {
            annotations: DESTRUCTIVE,
            description:
                'Delete a recipe from the household, for everyone in it. It also comes off the meal plan. ' +
                'There is no undo, so tell the user which recipe it is and confirm first.',
            inputSchema: z.object({ householdId, recipeId }),
            title: 'Delete recipe',
        },
        (args, ctx) =>
            run(async () => {
                const household = await resolveHousehold(mcpUserId(ctx), args.householdId);
                const recipe = await findRecipe(household, args.recipeId);
                await deleteRecipe(household.id, recipe.id);
                return {
                    deleted: { id: recipe.id, name: recipe.name },
                    household,
                    removedFromPlan: recipe.planDays.map((d) => dayKey(d.date) ?? 'any time'),
                };
            }),
    );
}

/** A live recipe of the household, or NotFoundError. */
async function findRecipe(household: { id: number; name: string }, id: number) {
    const recipe = await prisma.recipe.findFirst({
        include: {
            ingredients: { where: { deletedAt: null } },
            planDays: { where: { deletedAt: null } },
        },
        where: { deletedAt: null, householdId: household.id, id },
    });
    if (!recipe) throw new NotFoundError(`No recipe ${id} in ${household.name}.`);
    return recipe;
}
