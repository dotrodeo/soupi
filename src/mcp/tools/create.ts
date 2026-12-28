// Tools that save the assistant's own ideas: a meal from pantry items (like an in-app
// meal idea), or a full recipe it wrote. Plan either with add_to_meal_plan.
import type { McpServer } from '@modelcontextprotocol/server';

import { z } from 'zod';

import { upsertMeal } from '../../services/meal';
import { upsertRecipe } from '../../services/recipe';
import { householdId, mcpUserId, resolveHousehold, run, WRITE } from '../context';

const text = (max: number) => z.string().trim().min(1).max(max);

export function registerCreateTools(server: McpServer) {
    server.registerTool(
        'create_meal',
        {
            annotations: WRITE,
            description:
                'Save a meal: a named dish made from pantry items, with no amounts or steps (like the app’s ' +
                'meal ideas). Items are pantry item ids from get_pantry; mark sides or garnishes optional. ' +
                'Returns the meal id for add_to_meal_plan. For a dish with amounts and steps, use save_recipe.',
            inputSchema: z.object({
                householdId,
                items: z
                    .array(
                        z.object({
                            optional: z.boolean().optional(),
                            pantryItemId: z.number().int().positive(),
                        }),
                    )
                    .min(1)
                    .max(100),
                name: text(200).describe('e.g. "Chicken fried rice".'),
            }),
            title: 'Create meal',
        },
        (args, ctx) =>
            run(async () => {
                const household = await resolveHousehold(mcpUserId(ctx), args.householdId);
                // upsertMeal refuses pantry items that aren't this household's.
                const meal = await upsertMeal(household.id, { items: args.items, name: args.name });
                return {
                    household,
                    meal: {
                        id: meal.id,
                        items: meal.items.map((i) => ({
                            name: i.pantryItem.name,
                            optional: i.optional,
                            pantryItemId: i.pantryItemId,
                        })),
                        name: meal.name,
                    },
                };
            }),
    );

    server.registerTool(
        'save_recipe',
        {
            annotations: WRITE,
            description:
                'Save a new recipe to the household’s recipes: ingredient lines with amounts ("2 cups rice"), ' +
                'steps, and optionally times, servings, notes and tags. Use import_recipe instead for a recipe ' +
                'from a web page. Returns the recipe id for add_to_meal_plan.',
            inputSchema: z.object({
                cookTime: text(50).optional().describe('e.g. "25 min".'),
                householdId,
                ingredients: z
                    .array(
                        z.object({
                            line: text(300).describe(
                                'One ingredient line, e.g. "1 lb chicken thighs, diced".',
                            ),
                            optional: z.boolean().optional(),
                        }),
                    )
                    .min(1)
                    .max(100),
                instructions: z.array(text(2000)).min(1).max(50).describe('The steps, in order.'),
                name: text(200),
                notes: z.string().trim().max(10000).optional(),
                prepTime: text(50).optional(),
                servings: text(50).optional(),
                source: z
                    .string()
                    .url()
                    .max(2000)
                    .optional()
                    .describe('Where it came from, if a web page.'),
                tags: z
                    .array(text(50))
                    .max(20)
                    .optional()
                    .describe('e.g. ["dinner", "vegetarian"].'),
            }),
            title: 'Save recipe',
        },
        (args, ctx) =>
            run(async () => {
                const household = await resolveHousehold(mcpUserId(ctx), args.householdId);
                const recipe = await upsertRecipe(household.id, {
                    cookTime: args.cookTime ?? null,
                    ingredients: args.ingredients.map((i) => ({
                        optional: i.optional,
                        sentence: i.line,
                    })),
                    instructions: args.instructions,
                    name: args.name,
                    notes: args.notes || null,
                    prepTime: args.prepTime ?? null,
                    servings: args.servings ?? null,
                    source: args.source ?? null,
                    ...(args.tags?.length && {
                        tags: args.tags.map((name) => ({ name: name.toLowerCase() })),
                    }),
                });
                return {
                    household,
                    recipe: {
                        id: recipe.id,
                        ingredientCount: recipe.ingredients.length,
                        name: recipe.name,
                        tags: recipe.tags.map((t) => t.name),
                    },
                };
            }),
    );
}
