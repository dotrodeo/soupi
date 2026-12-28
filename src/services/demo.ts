// Demo sandboxes (sous-web's "try the demo"): each visitor gets a throwaway user
// and household filled with the sample kitchen in demo-data.ts, signed in with a
// soupi demo token instead of Clerk. Both expire after DEMO_TTL_MS and are then
// deleted, with everything in the household.
import { randomUUID } from 'node:crypto';

import prisma from '../../prisma';
import { DEFAULT_CATEGORIES, DEFAULT_SWAP_GROUPS, DEFAULT_TAGS } from '../../utils/constants';
import { DEMO_USER_PREFIX, signDemoToken } from '../../utils/demo-token';
import { generateUniqueJoinCode } from '../../utils/joinCode';
import logger from '../../utils/logger';
import { resetDemoAiUse } from '../middleware/require-ai-access';
import {
    DEMO_ALWAYS_HAVE,
    DEMO_MEALS,
    DEMO_PANTRY,
    DEMO_PLAN,
    DEMO_RECIPES,
    DemoStock,
} from './demo-data';
import { disarm } from './timer-scheduler';

export const DEMO_TTL_MS = 24 * 60 * 60 * 1000;
/** At most this many demos live at once, so a script can't fill the database. */
export const MAX_LIVE_DEMOS = 200;
const CLEANUP_EVERY_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface DemoSession {
    expiresAt: Date;
    householdId: number;
    token: string;
    userId: string;
}

export class DemoCapacityError extends Error {}

const stockFields = (stock: DemoStock) => ({
    isInShoppingList: stock === 'list',
    isInStock: stock === 'in' || stock === 'low',
    isLow: stock === 'low',
});

/** Creates a demo user and household with the sample kitchen, and signs its token. */
export async function createDemo(
    secret: string,
    today: string,
    now = new Date(),
): Promise<DemoSession> {
    const live = await prisma.household.count({ where: { demoExpiresAt: { gt: now } } });
    if (live >= MAX_LIVE_DEMOS) throw new DemoCapacityError('Too many live demos');

    const expiresAt = new Date(now.getTime() + DEMO_TTL_MS);
    const userId = `${DEMO_USER_PREFIX}${randomUUID().replace(/-/g, '')}`;

    const householdId = await prisma.$transaction(
        async (tx) => {
            const joinToken = await generateUniqueJoinCode(tx);
            const household = await tx.household.create({
                data: {
                    demoExpiresAt: expiresAt,
                    joinToken,
                    members: {
                        create: {
                            aiEnabled: true,
                            clerkId: userId,
                            demoExpiresAt: expiresAt,
                            email: '',
                            id: userId,
                            name: 'demo cook',
                        },
                    },
                    name: 'demo kitchen',
                    pantries: {
                        create: {
                            isDefault: true,
                            itemCategories: { create: DEFAULT_CATEGORIES },
                            name: 'My Pantry',
                        },
                    },
                    recipeTags: { create: DEFAULT_TAGS },
                    swapGroups: { create: DEFAULT_SWAP_GROUPS },
                },
                include: { pantries: { include: { itemCategories: true } } },
            });
            await tx.user.update({
                data: { defaultHouseholdId: household.id },
                where: { id: userId },
            });

            const pantry = household.pantries[0];
            const categoryIds = new Map(pantry.itemCategories.map((c) => [c.name, c.id]));
            const items = await tx.pantryItem.createManyAndReturn({
                data: DEMO_PANTRY.map((item) => ({
                    categoryId: categoryIds.get(item.category) ?? null,
                    isFavorite: item.favorite ?? false,
                    name: item.name,
                    pantryId: pantry.id,
                    purchasedAt: item.stock === 'in' || item.stock === 'low' ? now : null,
                    quantity: item.quantity ?? null,
                    ...stockFields(item.stock),
                })),
            });
            const itemIds = new Map(items.map((i) => [i.name, i.id]));

            await tx.ingredientLink.createMany({
                data: DEMO_ALWAYS_HAVE.map((name) => ({
                    householdId: household.id,
                    name,
                    pantryItemId: null,
                })),
            });

            const recipeIds = new Map<string, number>();
            for (const [index, recipe] of DEMO_RECIPES.entries()) {
                const created = await tx.recipe.create({
                    data: {
                        cookTime: recipe.cookTime,
                        householdId: household.id,
                        ingredients: {
                            create: recipe.ingredients.map((ingredient) => ({
                                item: ingredient.item,
                                optional: ingredient.optional ?? false,
                                sentence: ingredient.sentence,
                            })),
                        },
                        instructions: recipe.instructions,
                        lastMade: recipe.timesMade
                            ? new Date(now.getTime() - (index + 3) * DAY_MS)
                            : null,
                        name: recipe.name,
                        notes: recipe.notes,
                        prepTime: recipe.prepTime,
                        rating: recipe.rating ?? 0,
                        servings: recipe.servings,
                        tags: {
                            connect: recipe.tags.map((name) => ({
                                householdId_name: { householdId: household.id, name },
                            })),
                        },
                        timesMade: recipe.timesMade ?? 0,
                    },
                });
                recipeIds.set(recipe.name, created.id);
            }

            const mealIds = new Map<string, number>();
            for (const meal of DEMO_MEALS) {
                const created = await tx.meal.create({
                    data: {
                        householdId: household.id,
                        items: {
                            create: meal.items.map((item) => ({
                                optional: item.optional ?? false,
                                pantryItemId: itemIds.get(item.name)!,
                            })),
                        },
                        name: meal.name,
                    },
                });
                mealIds.set(meal.name, created.id);
            }

            const plan = await tx.plan.create({ data: { householdId: household.id } });
            for (const day of DEMO_PLAN) {
                await tx.planDay.create({
                    data: {
                        date: day.day == null ? null : planDate(today, day.day),
                        meals: { connect: (day.meals ?? []).map((n) => ({ id: mealIds.get(n)! })) },
                        planId: plan.id,
                        recipes: {
                            connect: (day.recipes ?? []).map((n) => ({ id: recipeIds.get(n)! })),
                        },
                    },
                });
            }

            return household.id;
        },
        { timeout: 20_000 },
    );

    return { expiresAt, householdId, token: signDemoToken(userId, expiresAt, secret), userId };
}

/** Deletes expired demo households (with everything in them) and demo users.
 *  Returns how many households were deleted. */
export async function deleteExpiredDemos(now = new Date()): Promise<number> {
    const households = await prisma.household.findMany({
        select: { id: true },
        where: { demoExpiresAt: { lt: now } },
    });
    const users = await prisma.user.findMany({
        select: { id: true, pushSubscriptions: { select: { timers: { select: { id: true } } } } },
        where: { demoExpiresAt: { lt: now } },
    });

    for (const { id: householdId } of households) {
        const inHousehold = { householdId };
        const inPantry = { pantry: inHousehold };
        await prisma.$transaction([
            prisma.ingredientLink.deleteMany({ where: inHousehold }),
            prisma.mealIdeaDismissal.deleteMany({ where: inHousehold }),
            prisma.planDay.deleteMany({ where: { plan: inHousehold } }),
            prisma.plan.deleteMany({ where: inHousehold }),
            // Meal items go with their meal (onDelete: Cascade).
            prisma.meal.deleteMany({ where: inHousehold }),
            prisma.ingredient.deleteMany({ where: { recipe: inHousehold } }),
            prisma.recipe.deleteMany({ where: inHousehold }),
            prisma.recipeTag.deleteMany({ where: inHousehold }),
            prisma.pantryItem.deleteMany({ where: inPantry }),
            prisma.itemCategory.deleteMany({ where: inPantry }),
            prisma.pantry.deleteMany({ where: inHousehold }),
            prisma.household.delete({ where: { id: householdId } }),
        ]);
    }

    if (users.length > 0) {
        users.forEach((u) =>
            u.pushSubscriptions.forEach((s) => s.timers.forEach((t) => disarm(t.id))),
        );
        const ids = users.map((u) => u.id);
        await prisma.$transaction([
            // Timers go with their subscription (onDelete: Cascade).
            prisma.pushSubscription.deleteMany({ where: { userId: { in: ids } } }),
            prisma.user.deleteMany({ where: { id: { in: ids } } }),
        ]);
        ids.forEach((id) => resetDemoAiUse(id));
    }

    return households.length;
}

/** Today's date as the client sees it, if it sent a valid one; else UTC's. */
export function demoToday(clientToday: unknown, now = new Date()): string {
    if (typeof clientToday === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(clientToday)) {
        const parsed = new Date(`${clientToday}T12:00:00.000Z`);
        // Within a day of the server's date: time zones, not arbitrary dates.
        if (!isNaN(parsed.getTime()) && Math.abs(parsed.getTime() - now.getTime()) < 2 * DAY_MS) {
            return clientToday;
        }
    }
    return now.toISOString().slice(0, 10);
}

/** Deletes expired demos now and then hourly; call once at start-up. */
export function startDemoCleanup(): NodeJS.Timeout {
    const run = () =>
        deleteExpiredDemos()
            .then((count) => {
                if (count) logger.info({ count }, 'expired demos deleted');
            })
            .catch((err) => logger.error({ err }, 'deleting expired demos failed'));
    void run();
    const timer = setInterval(run, CLEANUP_EVERY_MS);
    timer.unref();
    return timer;
}

/** "YYYY-MM-DD" plus `days`, as the client stores plan dates (noon UTC). */
function planDate(today: string, days: number): Date {
    const base = new Date(`${today}T12:00:00.000Z`);
    return new Date(base.getTime() + days * DAY_MS);
}
