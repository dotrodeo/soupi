import type { User as ClerkUser } from '@clerk/express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Deleting an account and leaving a household, against a real Postgres: what goes, what
// stays for the others, and that nobody is left without a household.

const auth = vi.hoisted(() => ({ userId: 'user_a' as null | string }));
const clerkDelete = vi.hoisted(() => vi.fn(async (): Promise<unknown> => ({})));
vi.mock('@clerk/express', () => ({
    clerkClient: { users: { deleteUser: clerkDelete, getUser: vi.fn() } },
    clerkMiddleware: () => (_req: unknown, _res: unknown, next: () => void) => next(),
    getAuth: () => ({ userId: auth.userId }),
}));
vi.mock('../../src/services/scraper', () => ({ scrapeRecipe: vi.fn(async () => null) }));

const { default: prisma } = await import('../../prisma');
const { default: app } = await import('../../src/app');
const { disarmAll } = await import('../../src/services/timer-scheduler');
const { createUser } = await import('../../src/services/user');

let server: Server;
let base: string;
/** The households a and b signed up with. */
let houseA: number;
let houseB: number;

async function as(userId: string, method: string, path: string, body?: unknown) {
    auth.userId = userId;
    const res = await fetch(`${base}${path}`, {
        body: body === undefined ? undefined : JSON.stringify(body),
        headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
        method,
    });
    const text = await res.text();
    return { json: text ? JSON.parse(text) : undefined, status: res.status };
}

async function resetDatabase() {
    const tables = await prisma.$queryRaw<{ tablename: string }[]>`
        SELECT tablename FROM pg_tables
        WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
    const list = tables.map((t) => `"public"."${t.tablename}"`).join(', ');
    await prisma.$executeRawUnsafe(`TRUNCATE ${list} RESTART IDENTITY CASCADE`);
}

/** Signs someone up and puts one of everything in their household. */
async function signUp(tag: string): Promise<number> {
    const user = await createUser({
        emailAddresses: [{ emailAddress: `${tag}@example.test` }],
        fullName: tag,
        id: `user_${tag}`,
    } as unknown as ClerkUser);
    const householdId = user.defaultHouseholdId!;
    const pantry = await prisma.pantry.findFirstOrThrow({ where: { householdId } });
    const item = await prisma.pantryItem.create({ data: { name: 'milk', pantryId: pantry.id } });
    const recipe = await prisma.recipe.create({
        data: {
            householdId,
            ingredients: { create: [{ item: 'milk', sentence: '1 cup milk' }] },
            name: `recipe ${tag}`,
            tags: { create: [{ householdId, name: 'quick' }] },
        },
    });
    const meal = await prisma.meal.create({
        data: { householdId, items: { create: [{ pantryItemId: item.id }] }, name: 'toast' },
    });
    const day = await prisma.planDay.findFirstOrThrow({ where: { plan: { householdId } } });
    await prisma.planDay.update({
        data: { meals: { connect: { id: meal.id } }, recipes: { connect: { id: recipe.id } } },
        where: { id: day.id },
    });
    await prisma.ingredientLink.create({
        data: { householdId, name: 'whole milk', pantryItemId: item.id },
    });
    await prisma.mealIdeaDismissal.create({ data: { householdId, name: 'soup' } });
    await prisma.pushSubscription.create({
        data: {
            auth: 'x',
            endpoint: `https://push.example.test/${tag}`,
            p256dh: 'x',
            timers: {
                create: {
                    detail: 'x',
                    endsAt: new Date(Date.now() + 60_000),
                    id: crypto.randomUUID(),
                    label: 'x',
                },
            },
            userId: user.id,
        },
    });
    return householdId;
}

/** Everyone into A's household. B keeps their own too, as joining does. */
const bJoinsA = async () => {
    const { joinToken } = await prisma.household.findUniqueOrThrow({ where: { id: houseA } });
    const { status } = await as('user_b', 'POST', `/household/${houseB}/join`, { joinToken });
    expect(status).toBe(200);
};

const rowsOf = async (householdId: number) => ({
    categories: await prisma.itemCategory.count({ where: { pantry: { householdId } } }),
    dismissals: await prisma.mealIdeaDismissal.count({ where: { householdId } }),
    households: await prisma.household.count({ where: { id: householdId } }),
    items: await prisma.pantryItem.count({ where: { pantry: { householdId } } }),
    links: await prisma.ingredientLink.count({ where: { householdId } }),
    meals: await prisma.meal.count({ where: { householdId } }),
    planDays: await prisma.planDay.count({ where: { plan: { householdId } } }),
    recipes: await prisma.recipe.count({ where: { householdId } }),
    swapGroups: await prisma.swapGroup.count({ where: { householdId } }),
    tags: await prisma.recipeTag.count({ where: { householdId } }),
});
const total = (rows: Record<string, number>) => Object.values(rows).reduce((a, b) => a + b);

beforeAll(async () => {
    server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(async () => {
    clerkDelete.mockReset().mockResolvedValue({});
    await resetDatabase();
    houseA = await signUp('a');
    houseB = await signUp('b');
});

afterAll(async () => {
    disarmAll();
    await new Promise((resolve) => server.close(resolve));
    await prisma.$disconnect();
});

describe('DELETE /user', () => {
    it('deletes the person, their sign-in and the household only they were in', async () => {
        const b = await rowsOf(houseB);
        expect((await as('user_a', 'DELETE', '/user')).status).toBe(204);

        expect(total(await rowsOf(houseA))).toBe(0);
        expect(await prisma.ingredient.count()).toBe(1);
        expect(await prisma.user.findMany({ select: { id: true } })).toEqual([{ id: 'user_b' }]);
        expect(await prisma.pushSubscription.count({ where: { userId: 'user_a' } })).toBe(0);
        expect(await prisma.timerAlert.count()).toBe(1);
        expect(clerkDelete).toHaveBeenCalledExactlyOnceWith('user_a');
        expect(await rowsOf(houseB)).toEqual(b);
    });

    it('leaves a shared household as it is for the others', async () => {
        await bJoinsA();
        const a = await rowsOf(houseA);
        expect((await as('user_a', 'DELETE', '/user')).status).toBe(204);

        expect(await rowsOf(houseA)).toEqual(a);
        const { json } = await as('user_b', 'GET', '/user');
        expect(json.defaultHouseholdId).toBe(houseA);
        expect((await as('user_b', 'GET', `/household/${houseA}/recipes`)).status).toBe(200);
    });

    it('leaves nothing when another of their phones signs up again meanwhile', async () => {
        clerkDelete.mockImplementationOnce(async () => signUp('a'));
        expect((await as('user_a', 'DELETE', '/user')).status).toBe(204);
        expect(await prisma.user.count()).toBe(1);
        expect(await prisma.household.count()).toBe(1);
    });

    it('can be tried again when Clerk fails', async () => {
        clerkDelete.mockRejectedValueOnce(new Error('clerk is down'));
        expect((await as('user_a', 'DELETE', '/user')).status).toBe(500);
        expect((await as('user_a', 'DELETE', '/user')).status).toBe(204);
        clerkDelete.mockRejectedValueOnce(Object.assign(new Error('gone'), { status: 404 }));
        expect((await as('user_a', 'DELETE', '/user')).status).toBe(204);
    });
});

describe('POST /household/:id/leave', () => {
    it('goes back to their own household, and says how many are in each', async () => {
        await bJoinsA();
        const before = (await as('user_b', 'GET', '/user')).json;
        expect(
            before.households.map((h: { _count: { members: number }; id: number }) => [
                h.id,
                h._count.members,
            ]),
        ).toEqual(
            expect.arrayContaining([
                [houseA, 2],
                [houseB, 1],
            ]),
        );

        const a = await rowsOf(houseA);
        const { json, status } = await as('user_b', 'POST', `/household/${houseA}/leave`);
        expect([status, json]).toEqual([200, { deleted: false, householdId: houseB }]);
        expect(await rowsOf(houseA)).toEqual(a);
        expect((await as('user_b', 'GET', `/household/${houseA}/recipes`)).status).toBe(403);
        expect((await as('user_b', 'GET', '/user')).json.defaultHouseholdId).toBe(houseB);
    });

    it('deletes the household when the last person leaves', async () => {
        await bJoinsA();
        const { json } = await as('user_b', 'POST', `/household/${houseB}/leave`);
        expect(json).toEqual({ deleted: true, householdId: houseA });
        expect(total(await rowsOf(houseB))).toBe(0);
    });

    it('gives someone without another household a new one', async () => {
        await bJoinsA();
        await as('user_b', 'POST', `/household/${houseB}/leave`);
        const { json, status } = await as('user_b', 'POST', `/household/${houseA}/leave`);
        expect(status).toBe(200);
        expect([houseA, houseB]).not.toContain(json.householdId);
        const fresh = await rowsOf(json.householdId);
        expect(fresh).toMatchObject({ households: 1, planDays: 1, recipes: 0 });
        expect(fresh.categories).toBeGreaterThan(0);
    });

    it('refuses when it’s all they have, and for a household they’re not in', async () => {
        const a = await rowsOf(houseA);
        expect((await as('user_a', 'POST', `/household/${houseA}/leave`)).status).toBe(409);
        expect((await as('user_b', 'POST', `/household/${houseA}/leave`)).status).toBe(403);
        expect(await rowsOf(houseA)).toEqual(a);
    });

    it('ends the live updates of the one who left', async () => {
        await bJoinsA();
        auth.userId = 'user_b';
        const stream = await fetch(`${base}/events/${houseA}`);
        const ended = stream.text();
        await as('user_b', 'POST', `/household/${houseA}/leave`);
        expect(await ended).toContain('connected');
    });
});
