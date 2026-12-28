import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// Demo mode: POST /demo makes a throwaway household with sample data and signs a
// demo token. These run the real app against a real Postgres, with Clerk signed
// out (getAuth gives no user), so every authenticated request here is the demo's.

vi.mock('@clerk/express', () => ({
    clerkClient: { users: { getUser: vi.fn() } },
    clerkMiddleware: () => (_req: unknown, _res: unknown, next: () => void) => next(),
    getAuth: () => ({ userId: null }),
}));
const scrapeRecipe = vi.hoisted(() => vi.fn(async () => null));
vi.mock('../../src/services/scraper', () => ({ scrapeRecipe }));
const generateIdeas = vi.hoisted(() => vi.fn(async (): Promise<unknown[]> => []));
vi.mock('../../src/services/meal-ideas-ai', () => ({ generateIdeas }));

process.env.DEMO_TOKEN_SECRET = 'integration-demo-secret-0123456789abcdef';
process.env.ANTHROPIC_API_KEY ??= 'sk-ant-integration';

const { default: prisma } = await import('../../prisma');
const { default: app } = await import('../../src/app');
const { disarmAll } = await import('../../src/services/timer-scheduler');
const { DEMO_AI_LIMIT } = await import('../../src/middleware/require-ai-access');
const { deleteExpiredDemos } = await import('../../src/services/demo');
const { DEFAULT_SWAP_GROUPS } = await import('../../utils/constants');
const { DEMO_PANTRY, DEMO_RECIPES } = await import('../../src/services/demo-data');

let server: Server;
let base: string;

async function call(method: string, path: string, token?: null | string, body?: unknown) {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${base}${path}`, {
        body: body === undefined ? undefined : JSON.stringify(body),
        headers,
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

/** A real (Clerk) user's household, which the demo must never reach or change. */
async function seedRealHousehold() {
    const user = await prisma.user.create({
        data: { clerkId: 'clerk_real', email: 'real@example.test', id: 'user_real', name: 'real' },
    });
    const household = await prisma.household.create({
        data: {
            joinToken: 'REAL-0001',
            members: { connect: { id: user.id } },
            name: 'real house',
            recipes: { create: { name: 'real recipe' } },
        },
    });
    return { household, user };
}

let token: string;
let householdId: number;
let real: Awaited<ReturnType<typeof seedRealHousehold>>;

beforeAll(async () => {
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await resetDatabase();
    real = await seedRealHousehold();

    const today = new Date().toISOString().slice(0, 10);
    const created = await call('POST', '/demo', null, { today });
    expect(created.status).toBe(200);
    token = created.json.token;
    expect(token).toMatch(/^demo\./);
    expect(new Date(created.json.expiresAt).getTime()).toBeGreaterThan(Date.now());

    const user = await call('GET', '/user', token);
    expect(user.status).toBe(200);
    householdId = user.json.defaultHouseholdId;
});
afterAll(async () => {
    disarmAll();
    server.close();
    await prisma.$disconnect();
});

describe('POST /demo', () => {
    it('creates a demo user with AI on and a household of sample data', async () => {
        const user = await call('GET', '/user', token);
        expect(user.json).toMatchObject({ aiEnabled: true, name: 'demo cook' });
        expect(user.json.id).toMatch(/^demo_/);
        expect(user.json.households).toHaveLength(1);

        const recipes = await call('GET', `/household/${householdId}/recipes`, token);
        expect(recipes.status).toBe(200);
        expect(recipes.json).toHaveLength(DEMO_RECIPES.length);

        const plan = await call('GET', `/household/${householdId}/plan`, token);
        expect(plan.status).toBe(200);
        expect(plan.json.planDays.length).toBeGreaterThan(0);

        const items = await prisma.pantryItem.count({ where: { pantry: { householdId } } });
        expect(items).toBe(DEMO_PANTRY.length);

        const swaps = await call('GET', `/household/${householdId}/swap-groups`, token);
        expect(swaps.json).toHaveLength(DEFAULT_SWAP_GROUPS.length);
    });

    it('lets the demo change its own data', async () => {
        const recipe = (await call('GET', `/household/${householdId}/recipes`, token)).json[0];
        const res = await call('DELETE', `/household/${householdId}/recipes/${recipe.id}`, token);
        expect(res.status).toBeLessThan(300);
    });
});

describe('demo boundaries', () => {
    it('refuses a forged, tampered or unsigned demo token', async () => {
        const [, payload, signature] = token.split('.');
        const forged = `demo.${Buffer.from(JSON.stringify({ exp: 9e9, sub: 'user_real' })).toString('base64url')}.${signature}`;
        for (const bad of [forged, `demo.${payload}.AAAA`, `demo.${payload}`, 'demo.']) {
            expect((await call('GET', '/user', bad)).status).toBe(401);
        }
    });

    it("can't reach a real household", async () => {
        const id = real.household.id;
        expect((await call('GET', `/household/${id}/recipes`, token)).status).toBe(403);
        const join = await call('POST', `/household/${id}/join`, token, {
            joinToken: 'REAL-0001',
        });
        expect(join.status).toBe(403);
        const members = await prisma.household.findUnique({
            include: { members: true },
            where: { id },
        });
        expect(members?.members.map((m) => m.id)).toEqual(['user_real']);
    });

    it("isn't a Clerk user, so it can't sync", async () => {
        expect((await call('POST', '/user/sync', token)).status).toBe(403);
    });

    it('never uses AI for recipe import', async () => {
        await call(
            'GET',
            `/household/${householdId}/recipes/scrape?url=https://example.test/r`,
            token,
        );
        expect(scrapeRecipe).toHaveBeenCalledWith('https://example.test/r', { allowAi: false });
    });

    it(`allows ${DEMO_AI_LIMIT} meal idea requests, then 429`, async () => {
        for (let i = 0; i < DEMO_AI_LIMIT; i++) {
            const res = await call('POST', `/household/${householdId}/meal-ideas`, token, {
                steer: `try ${i}`,
            });
            expect(res.status).toBe(200);
        }
        const over = await call('POST', `/household/${householdId}/meal-ideas`, token, {});
        expect(over.status).toBe(429);
        // Dismissing isn't metered.
        const dismiss = await call(
            'POST',
            `/household/${householdId}/meal-ideas/dismissals`,
            token,
            { name: 'toast' },
        );
        expect(dismiss.status).toBeLessThan(300);
    });
});

describe('deleteExpiredDemos()', () => {
    it('deletes expired demos and everything in them, and nothing else', async () => {
        const later = new Date(Date.now() + 25 * 60 * 60 * 1000);
        expect(await deleteExpiredDemos(new Date())).toBe(0);
        expect(await deleteExpiredDemos(later)).toBe(1);

        expect(await prisma.household.findUnique({ where: { id: householdId } })).toBeNull();
        expect(await prisma.user.count({ where: { id: { startsWith: 'demo_' } } })).toBe(0);
        for (const count of [
            prisma.recipe.count({ where: { householdId } }),
            prisma.pantry.count({ where: { householdId } }),
            prisma.meal.count({ where: { householdId } }),
            prisma.plan.count({ where: { householdId } }),
            prisma.swapGroup.count({ where: { householdId } }),
        ]) {
            expect(await count).toBe(0);
        }
        expect(await prisma.recipe.count({ where: { householdId: real.household.id } })).toBe(1);
        expect(await prisma.user.findUnique({ where: { id: 'user_real' } })).not.toBeNull();
    });
});
