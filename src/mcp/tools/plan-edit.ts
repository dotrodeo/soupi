// Meal plan and "made it" write tools.
import type { McpServer } from '@modelcontextprotocol/server';

import { z } from 'zod';

import prisma from '../../../prisma';
import { NotFoundError } from '../../middleware/errors';
import { completeMeal } from '../../services/meal';
import {
    addMealsToPlanDay,
    addPlanDay,
    addRecipesToPlanDay,
    createPlan,
    removeMealFromPlanDay,
    removeRecipeFromPlanDay,
} from '../../services/plan';
import { completeRecipe } from '../../services/recipe';
import {
    dayKey,
    householdId,
    mcpUserId,
    resolveHousehold,
    run,
    ToolError,
    WRITE,
} from '../context';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'A date as YYYY-MM-DD');
const ids = z.array(z.number().int().positive()).max(50);

export function registerPlanEditTools(server: McpServer) {
    server.registerTool(
        'add_to_meal_plan',
        {
            annotations: WRITE,
            description:
                'Plan saved recipes and/or meals for a date, or for "any time" when no date is given. ' +
                'Ids come from search_recipes (recipes) and get_meal_plan (meals). Use the user’s local date.',
            inputSchema: z.object({
                date: date.optional().describe('YYYY-MM-DD. Leave out for the "any time" list.'),
                householdId,
                mealIds: ids.optional(),
                recipeIds: ids.optional(),
            }),
            title: 'Add to meal plan',
        },
        (args, ctx) =>
            run(async () => {
                if (!args.recipeIds?.length && !args.mealIds?.length) {
                    throw new ToolError('Give recipeIds and/or mealIds to plan.');
                }
                const household = await resolveHousehold(mcpUserId(ctx), args.householdId);
                // Check ownership before creating a plan day for nothing.
                await requireOwned(household.id, args.recipeIds ?? [], args.mealIds ?? []);
                const planDayId = await planDayFor(household.id, args.date ?? null);
                if (args.recipeIds?.length) {
                    await addRecipesToPlanDay(household.id, {
                        planDayId,
                        recipeIds: args.recipeIds,
                    });
                }
                if (args.mealIds?.length) {
                    await addMealsToPlanDay(household.id, { mealIds: args.mealIds, planDayId });
                }
                return { date: args.date ?? 'any time', household, planDayId };
            }),
    );

    server.registerTool(
        'remove_from_meal_plan',
        {
            annotations: WRITE,
            description:
                'Take a recipe or a meal off one day of the meal plan (planDayId from get_meal_plan). ' +
                'The recipe or meal itself is kept.',
            inputSchema: z.object({
                householdId,
                mealId: z.number().int().positive().optional(),
                planDayId: z.number().int().positive(),
                recipeId: z.number().int().positive().optional(),
            }),
            title: 'Remove from meal plan',
        },
        (args, ctx) =>
            run(async () => {
                if (!args.recipeId === !args.mealId)
                    throw new ToolError('Give exactly one of recipeId or mealId.');
                const household = await resolveHousehold(mcpUserId(ctx), args.householdId);
                if (args.recipeId) {
                    await removeRecipeFromPlanDay(household.id, {
                        planDayId: args.planDayId,
                        recipeId: args.recipeId,
                    });
                } else {
                    await removeMealFromPlanDay(household.id, {
                        mealId: args.mealId!,
                        planDayId: args.planDayId,
                    });
                }
                return { household, removed: true };
            }),
    );

    server.registerTool(
        'mark_made',
        {
            annotations: WRITE,
            description:
                'Record that a recipe or meal was cooked, as the app’s "made it" does: it comes off the meal ' +
                'plan, and the pantry items it used up go out of stock (favorites go back on the shopping ' +
                'list) or are marked running low. For a recipe, optionally rate it (1-5) and add a note. ' +
                'Ask the user which items ran out or low rather than guessing.',
            inputSchema: z.object({
                finishedPantryItemIds: ids.optional().describe('Pantry items used up.'),
                householdId,
                lowPantryItemIds: ids.optional().describe('Pantry items now running low.'),
                mealId: z.number().int().positive().optional(),
                note: z
                    .string()
                    .trim()
                    .min(1)
                    .max(1000)
                    .optional()
                    .describe('Recipe only: a line added to its notes.'),
                rating: z.number().int().min(1).max(5).optional().describe('Recipe only.'),
                recipeId: z.number().int().positive().optional(),
            }),
            title: 'Mark made',
        },
        (args, ctx) =>
            run(async () => {
                if (!args.recipeId === !args.mealId)
                    throw new ToolError('Give exactly one of recipeId or mealId.');
                const household = await resolveHousehold(mcpUserId(ctx), args.householdId);
                const usage = {
                    finishedPantryItems: args.finishedPantryItemIds,
                    lowPantryItems: args.lowPantryItemIds,
                };
                if (args.recipeId) {
                    await requireOwned(household.id, [args.recipeId], []);
                    await completeRecipe(household.id, {
                        ...usage,
                        note: args.note,
                        rating: args.rating,
                        recipeId: args.recipeId,
                    });
                } else {
                    await completeMeal(household.id, args.mealId!, usage);
                }
                return { household, made: true };
            }),
    );
}

/** The household's plan day for a date (YYYY-MM-DD) or "any time" (null), made if missing. */
async function planDayFor(householdId: number, day: null | string): Promise<number> {
    const plan =
        (await prisma.plan.findFirst({
            include: { planDays: { where: { deletedAt: null } } },
            where: { deletedAt: null, householdId },
        })) ?? null;
    const planId = plan?.id ?? (await createPlan(householdId)).id;
    const existing = plan?.planDays.find((d) => dayKey(d.date) === day);
    if (existing) return existing.id;
    // Noon UTC, as sous-web saves a day, so the day key is the same in every time zone.
    const when = day ? new Date(`${day}T12:00:00.000Z`) : null;
    await addPlanDay(householdId, { date: when as Date, planId });
    const created = await prisma.planDay.findFirst({
        orderBy: { id: 'desc' },
        where: { date: when, deletedAt: null, planId },
    });
    if (!created) throw new Error('Plan day was not created');
    return created.id;
}

/** Every id is a live recipe / meal of this household, or a NotFoundError. */
async function requireOwned(householdId: number, recipeIds: number[], mealIds: number[]) {
    const [recipes, meals] = await Promise.all([
        recipeIds.length
            ? prisma.recipe.count({
                  where: { deletedAt: null, householdId, id: { in: [...new Set(recipeIds)] } },
              })
            : 0,
        mealIds.length
            ? prisma.meal.count({
                  where: { deletedAt: null, householdId, id: { in: [...new Set(mealIds)] } },
              })
            : 0,
    ]);
    if (recipes !== new Set(recipeIds).size) throw new NotFoundError('Recipe not found');
    if (meals !== new Set(mealIds).size) throw new NotFoundError('Meal not found');
}
