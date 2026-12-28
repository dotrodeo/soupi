// Saved meal tools: list, edit and delete the household's meals (create_meal is in create.ts).
import type { McpServer } from '@modelcontextprotocol/server';

import { z } from 'zod';

import prisma from '../../../prisma';
import { NotFoundError } from '../../middleware/errors';
import { deleteMeal, mealInclude, type MealWithItems, upsertMeal } from '../../services/meal';
import {
    dayKey,
    DESTRUCTIVE,
    householdId,
    mcpUserId,
    READ_ONLY,
    resolveHousehold,
    run,
    ToolError,
    WRITE,
} from '../context';

const mealId = z.number().int().positive().describe('A meal id from get_meals or get_meal_plan.');

export function registerMealTools(server: McpServer) {
    server.registerTool(
        'get_meals',
        {
            annotations: READ_ONLY,
            description:
                'The household’s saved meals (named dishes made from pantry items, not recipes), planned or ' +
                'not, most recently changed or made first. Plan one again with add_to_meal_plan.',
            inputSchema: z.object({
                householdId,
                query: z.string().optional().describe('Words in the meal name.'),
            }),
            title: 'Get meals',
        },
        (args, ctx) =>
            run(async () => {
                const household = await resolveHousehold(mcpUserId(ctx), args.householdId);
                const query = args.query?.trim();
                const meals = await prisma.meal.findMany({
                    include: { ...mealInclude, planDays: { where: { deletedAt: null } } },
                    orderBy: { updatedAt: 'desc' },
                    where: {
                        deletedAt: null,
                        householdId: household.id,
                        ...(query && { name: { contains: query, mode: 'insensitive' } }),
                    },
                });
                return {
                    count: meals.length,
                    household,
                    meals: meals.map((meal) => ({
                        ...summary(meal),
                        plannedOn: meal.planDays.map((d) => dayKey(d.date) ?? 'any time'),
                    })),
                };
            }),
    );

    server.registerTool(
        'update_meal',
        {
            annotations: WRITE,
            description:
                'Rename a saved meal or change its pantry items. items is the whole list: send every item ' +
                'that should stay, since any left out are removed from the meal. Days it’s planned on show ' +
                'the change.',
            inputSchema: z.object({
                householdId,
                items: z
                    .array(
                        z.object({
                            optional: z.boolean().optional().describe('Default false.'),
                            pantryItemId: z.number().int().positive(),
                        }),
                    )
                    .min(1)
                    .max(100)
                    .optional()
                    .describe('Pantry item ids from get_pantry.'),
                mealId,
                name: z.string().trim().min(1).max(200).optional(),
            }),
            title: 'Update meal',
        },
        (args, ctx) =>
            run(async () => {
                if (!args.name && !args.items)
                    throw new ToolError('Nothing to change. Give a name or items.');
                const household = await resolveHousehold(mcpUserId(ctx), args.householdId);
                const existing = await findMeal(household, args.mealId);
                const meal = await upsertMeal(household.id, {
                    id: existing.id,
                    items: args.items ?? existing.items,
                    name: args.name ?? existing.name,
                });
                return { household, meal: summary(meal) };
            }),
    );

    server.registerTool(
        'delete_meal',
        {
            annotations: DESTRUCTIVE,
            description:
                'Delete a saved meal. It also comes off the meal plan; its pantry items stay. To only ' +
                'unplan it, use remove_from_meal_plan. There is no undo, so confirm with the user first.',
            inputSchema: z.object({ householdId, mealId }),
            title: 'Delete meal',
        },
        (args, ctx) =>
            run(async () => {
                const household = await resolveHousehold(mcpUserId(ctx), args.householdId);
                const meal = await findMeal(household, args.mealId);
                await deleteMeal(household.id, meal.id);
                return { deleted: { id: meal.id, name: meal.name }, household };
            }),
    );
}

/** A live meal of the household, or NotFoundError. */
async function findMeal(household: { id: number; name: string }, id: number) {
    const meal = await prisma.meal.findFirst({
        include: mealInclude,
        where: { deletedAt: null, householdId: household.id, id },
    });
    if (!meal) throw new NotFoundError(`No meal ${id} in ${household.name}.`);
    return meal;
}

function summary(meal: MealWithItems) {
    return {
        id: meal.id,
        items: meal.items.map((i) => ({
            name: i.pantryItem.name,
            optional: i.optional,
            pantryItemId: i.pantryItemId,
        })),
        lastMade: meal.lastMade?.toISOString() ?? null,
        name: meal.name,
    };
}
