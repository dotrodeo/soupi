import { User as ClerkUser } from '@clerk/express';
import { Prisma, User } from '@prisma/client';

import prisma from '../../prisma';
import { SSEMessageType } from '../../utils/constants';
import { generateUniqueJoinCode } from '../../utils/joinCode';
import { broadcast } from '../../utils/sse';
import { newHousehold } from './household';

/** With how many people are in each: leaving one as its last member deletes it. */
const withHouseholds = {
    households: { include: { _count: { select: { members: true } } } },
} satisfies Prisma.UserInclude;

export async function createUser(user: ClerkUser): Promise<User> {
    return prisma.$transaction(async (tx) => {
        const joinToken = await generateUniqueJoinCode(tx);
        const created = await tx.user.create({
            data: {
                clerkId: user.id,
                email: user.emailAddresses?.[0]?.emailAddress || '',
                households: {
                    create: newHousehold(joinToken),
                },
                id: user.id,
                name: user.fullName || '',
            },
            include: withHouseholds,
        });

        const householdId = created.households?.[0]?.id;
        if (!householdId) return created;

        const updated = await tx.user.update({
            data: { defaultHouseholdId: householdId },
            include: withHouseholds,
            where: { id: created.id },
        });

        return updated;
    });
}

export async function getById(id: string): Promise<null | User> {
    return prisma.user.findUnique({
        include: withHouseholds,
        where: { id },
    });
}

export async function sync(user: ClerkUser): Promise<User> {
    const existing = await prisma.user.findUnique({
        where: { clerkId: user.id },
    });

    if (!existing) {
        return await createUser(user);
    }

    return await broadcast(
        existing.defaultHouseholdId!,
        SSEMessageType.USER_UPDATE,
        'syncUser',
        async () => {
            return await prisma.user.update({
                data: {
                    clerkId: user.id,
                    email: user.emailAddresses[0]?.emailAddress || '',
                    name: user.fullName || '',
                },
                include: withHouseholds,
                where: { id: existing.id },
            });
        },
    );
}

export async function updateUser(id: string, patch: Partial<User>): Promise<User> {
    return await broadcast(
        (await getById(id))!.defaultHouseholdId!,
        SSEMessageType.USER_UPDATE,
        'updateUser',
        async () => {
            if ('defaultHouseholdId' in patch) {
                throw new Error(
                    'Use `householdService.joinHousehold` to update defaultHouseholdId',
                );
            }

            if ('clerkId' in patch || 'email' in patch || 'name' in patch) {
                throw new Error('Use `userService.sync` to update clerk parameters');
            }

            return prisma.user.update({
                data: patch,
                include: withHouseholds,
                where: { id },
            });
        },
    );
}
