// Meal plan tool (read-only).
import type { McpServer } from '@modelcontextprotocol/server';

import { z } from 'zod';

import prisma from '../../../prisma';
import { dayKey, householdId, mcpUserId, READ_ONLY, resolveHousehold, run } from '../context';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'A date as YYYY-MM-DD');

export function registerPlanTools(server: McpServer) {
    server.registerTool(
        'get_meal_plan',
        {
            annotations: READ_ONLY,
            description:
                'The household’s meal plan: what recipes and meals are planned on which dates, plus the ' +
                '"any time" list (no date). A meal is a planned dish that isn’t a saved recipe, made from ' +
                'pantry items. Dates are YYYY-MM-DD; pass the user’s local today as from to skip past days.',
            inputSchema: z.object({
                from: date.optional().describe('First date to include. Default: every date.'),
                householdId,
                to: date.optional().describe('Last date to include. Default: every date.'),
            }),
            title: 'Get meal plan',
        },
        (args, ctx) =>
            run(async () => {
                const household = await resolveHousehold(mcpUserId(ctx), args.householdId);
                const plan = await prisma.plan.findFirst({
                    include: {
                        planDays: {
                            include: {
                                meals: {
                                    include: { items: { include: { pantryItem: true } } },
                                    where: { deletedAt: null },
                                },
                                recipes: { select: { deletedAt: true, id: true, name: true } },
                            },
                            where: { deletedAt: null },
                        },
                    },
                    where: { deletedAt: null, householdId: household.id },
                });
                const days = (plan?.planDays ?? [])
                    .map((day) => ({
                        date: dayKey(day.date),
                        meals: day.meals.map((meal) => ({
                            id: meal.id,
                            items: meal.items.map((i) => ({
                                name: i.pantryItem.name,
                                optional: i.optional,
                                pantryItemId: i.pantryItemId,
                            })),
                            name: meal.name,
                        })),
                        planDayId: day.id,
                        recipes: day.recipes
                            .filter((r) => !r.deletedAt)
                            .map((r) => ({ id: r.id, name: r.name })),
                    }))
                    .filter(
                        (day) =>
                            day.date == null ||
                            ((!args.from || day.date >= args.from) &&
                                (!args.to || day.date <= args.to)),
                    )
                    .filter((day) => day.recipes.length || day.meals.length);
                // Each keeps its day's id, which remove_from_meal_plan needs.
                const anyTime = days.filter((d) => d.date == null);
                const dated = days
                    .filter((d) => d.date != null)
                    .sort((a, b) => a.date!.localeCompare(b.date!));
                return {
                    anyTime: {
                        meals: anyTime.flatMap(({ meals, planDayId }) =>
                            meals.map((m) => ({ ...m, planDayId })),
                        ),
                        recipes: anyTime.flatMap(({ planDayId, recipes }) =>
                            recipes.map((r) => ({ ...r, planDayId })),
                        ),
                    },
                    days: dated,
                    household,
                };
            }),
    );
}
