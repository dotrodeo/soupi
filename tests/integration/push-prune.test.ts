import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Pruning stale push subscriptions (soupi#22) against a real Postgres: the
// "not seen for 90 days" query must pick exactly the stale rows.

vi.mock('../../src/services/scraper', () => ({ scrapeRecipe: vi.fn(async () => null) }));

const { default: prisma } = await import('../../prisma');
const { pruneStaleSubscriptions, STALE_AFTER_MS } = await import('../../src/services/push');

const now = new Date('2026-11-29T12:00:00Z');
const daysAgo = (d: number) => new Date(now.getTime() - d * 24 * 60 * 60 * 1000);

async function resetDatabase() {
    const tables = await prisma.$queryRaw<{ tablename: string }[]>`
        SELECT tablename FROM pg_tables
        WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
    const list = tables.map((t) => `"public"."${t.tablename}"`).join(', ');
    await prisma.$executeRawUnsafe(`TRUNCATE ${list} RESTART IDENTITY CASCADE`);
}

beforeEach(async () => {
    await resetDatabase();
    await prisma.user.create({
        data: { clerkId: 'clerk_p', email: 'p@example.test', id: 'it_user_p', name: 'p' },
    });
});
afterAll(async () => {
    await prisma.$disconnect();
});

describe('pruneStaleSubscriptions()', () => {
    it('deletes only subscriptions not seen for 90 days, with their timers', async () => {
        const sub = (tag: string, createdAt: Date, lastUsedAt: Date | null) =>
            prisma.pushSubscription.create({
                data: {
                    auth: 'a',
                    createdAt,
                    endpoint: `https://web.push.apple.com/${tag}`,
                    lastUsedAt,
                    p256dh: 'p',
                    userId: 'it_user_p',
                },
            });
        await sub('used-yesterday', daysAgo(400), daysAgo(1));
        await sub('used-89-days-ago', daysAgo(400), daysAgo(89));
        const stale = await sub('used-91-days-ago', daysAgo(400), daysAgo(91));
        await sub('new-never-used', daysAgo(10), null);
        await sub('old-never-used', daysAgo(120), null);
        await prisma.timerAlert.create({
            data: {
                detail: 'chili',
                endsAt: daysAgo(-1),
                id: '11111111-1111-4111-8111-111111111111',
                label: 'step 1',
                subscriptionId: stale.id,
            },
        });

        expect(await pruneStaleSubscriptions(now)).toBe(2);

        const left = await prisma.pushSubscription.findMany({ orderBy: { id: 'asc' } });
        expect(left.map((s) => s.endpoint.split('/').pop())).toEqual([
            'used-yesterday',
            'used-89-days-ago',
            'new-never-used',
        ]);
        expect(await prisma.timerAlert.count()).toBe(0);
        expect(STALE_AFTER_MS).toBe(90 * 24 * 60 * 60 * 1000);
    });
});
