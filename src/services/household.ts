import { Prisma } from '@prisma/client';

import prisma from '../../prisma';
import { DEFAULT_CATEGORIES, DEFAULT_SWAP_GROUPS } from '../../utils/constants';
import { generateUniqueJoinCode } from '../../utils/joinCode';
import { dropClients } from '../../utils/sse';
import { disarm } from './timer-scheduler';

type Tx = Prisma.TransactionClient;

/** Makes the user a member of the household with this code, and switches them to it.
 *  Demo households are throwaway sandboxes: nobody joins one. */
export async function joinHousehold(
    userId: string,
    joinToken: string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<Prisma.HouseholdGetPayload<{ include?: any }>> {
    // Join codes are stored uppercase (e.g. FERN-2931); normalize so a
    // hand-typed lowercase code or stray whitespace still matches.
    const household = await prisma.household.findFirstOrThrow({
        where: {
            deletedAt: null,
            demoExpiresAt: null,
            joinToken: joinToken.trim().toUpperCase(),
        },
    });

    const [, joinedHousehold] = await prisma.$transaction([
        prisma.user.update({
            data: {
                defaultHouseholdId: household.id,
            },
            where: { id: userId },
        }),
        prisma.household.update({
            data: {
                members: {
                    connect: { id: userId },
                },
            },
            where: { id: household.id },
        }),
    ]);

    return joinedHousehold;
}

/** Long enough to delete a household with years of recipes in it. */
const DELETE_TIMEOUT_MS = 30_000;

/** What a household starts with. */
export const newHousehold = (joinToken: string) =>
    ({
        joinToken,
        name: 'My Household',
        pantries: {
            create: {
                isDefault: true,
                itemCategories: { create: DEFAULT_CATEGORIES },
                name: 'My Pantry',
            },
        },
        plans: { create: { planDays: { create: { date: null } } } },
        swapGroups: { create: DEFAULT_SWAP_GROUPS },
    }) satisfies Prisma.HouseholdCreateWithoutMembersInput;

/** Deletes a household for good, with everything in it. */
export async function deleteHouseholdData(tx: Tx, householdId: number): Promise<void> {
    const inHousehold = { householdId };
    const inPantry = { pantry: inHousehold };
    await tx.ingredientLink.deleteMany({ where: inHousehold });
    await tx.mealIdeaDismissal.deleteMany({ where: inHousehold });
    await tx.planDay.deleteMany({ where: { plan: inHousehold } });
    await tx.plan.deleteMany({ where: inHousehold });
    // Meal items go with their meal, and swap groups with the household (onDelete: Cascade).
    await tx.meal.deleteMany({ where: inHousehold });
    await tx.ingredient.deleteMany({ where: { recipe: inHousehold } });
    await tx.recipe.deleteMany({ where: inHousehold });
    await tx.recipeTag.deleteMany({ where: inHousehold });
    await tx.pantryItem.deleteMany({ where: inPantry });
    await tx.itemCategory.deleteMany({ where: inPantry });
    await tx.pantry.deleteMany({ where: inHousehold });
    await tx.household.delete({ where: { id: householdId } });
}

/** Deletes the user and every household that only they were in. Shared households stay,
 *  with what the user added to them. Their sign-in (Clerk) is the caller's to delete. */
export async function deleteUser(userId: string): Promise<void> {
    const user = await prisma.user.findUnique({
        include: {
            households: { orderBy: { id: 'asc' }, select: { id: true } },
            pushSubscriptions: { include: { timers: { select: { id: true } } } },
        },
        where: { id: userId },
    });
    if (!user) return;
    await prisma.$transaction(
        async (tx) => {
            for (const { id } of user.households) await removeMember(tx, id, userId);
            // Timers go with their subscription (onDelete: Cascade).
            await tx.pushSubscription.deleteMany({ where: { userId } });
            await tx.user.delete({ where: { id: userId } });
        },
        { timeout: DELETE_TIMEOUT_MS },
    );
    user.pushSubscriptions.forEach((s) => s.timers.forEach((t) => disarm(t.id)));
    user.households.forEach(({ id }) => dropClients(id, userId));
}

/** Takes the user out of a household, and switches them to another of theirs, or to a new
 *  empty one. A household is deleted when its last member leaves. Null when it's all they
 *  have and nobody else is in it: there's nothing to leave. */
export async function leaveHousehold(
    userId: string,
    householdId: number,
): Promise<null | { deleted: boolean; householdId: number }> {
    const result = await prisma.$transaction(
        async (tx) => {
            const next = await tx.household.findFirst({
                orderBy: { id: 'asc' },
                where: {
                    deletedAt: null,
                    id: { not: householdId },
                    members: { some: { id: userId } },
                },
            });
            if (!next && !(await hasOthers(tx, householdId, userId))) return null;
            const { id } =
                next ??
                (await tx.household.create({
                    data: {
                        ...newHousehold(await generateUniqueJoinCode(tx)),
                        members: { connect: { id: userId } },
                    },
                }));
            await tx.user.update({ data: { defaultHouseholdId: id }, where: { id: userId } });
            return { deleted: await removeMember(tx, householdId, userId), householdId: id };
        },
        { timeout: DELETE_TIMEOUT_MS },
    );
    if (result) dropClients(householdId, userId);
    return result;
}

/** Whether anyone else is in the household. Holds its row, so that someone joining waits
 *  until the transaction is done instead of landing in a household being deleted. */
async function hasOthers(tx: Tx, householdId: number, userId: string): Promise<boolean> {
    await tx.$queryRaw`SELECT id FROM "Household" WHERE id = ${householdId} FOR UPDATE`;
    const others = await tx.user.count({
        where: { households: { some: { id: householdId } }, id: { not: userId } },
    });
    return others > 0;
}

/** Returns whether the household was deleted, because nobody else was in it. */
async function removeMember(tx: Tx, householdId: number, userId: string): Promise<boolean> {
    if (!(await hasOthers(tx, householdId, userId))) {
        await deleteHouseholdData(tx, householdId);
        return true;
    }
    await tx.household.update({
        data: { members: { disconnect: { id: userId } } },
        where: { id: householdId },
    });
    return false;
}
