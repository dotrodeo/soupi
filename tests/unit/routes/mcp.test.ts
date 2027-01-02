import { describe, expect, it, vi } from 'vitest';

import { prismaMock } from '../../mocks/prisma';
import { GOOD_TOKEN, useMcpServer } from '../mcp/harness';

// The /mcp endpoint end to end: auth, discovery and the read tools.
const getUser = vi.hoisted(() => vi.fn());
const getUserListWithoutCount = vi.hoisted(() => vi.fn());
vi.mock('@clerk/express', () => ({ clerkClient: { users: { getUser, getUserListWithoutCount } } }));
const { mcpRoutes } = await import('../../../src/routes/mcp');
const { call, connect, state } = useMcpServer();

describe('mcpRoutes', () => {
    it('is off without a resource URL', () => {
        expect(mcpRoutes({ resourceUrl: null })).toBeNull();
    });

    it('serves protected resource metadata pointing at Clerk', async () => {
        const res = await fetch(`${state.base}/.well-known/oauth-protected-resource/mcp`);
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.resource).toBe(state.resourceUrl);
        expect(body.authorization_servers).toEqual(['https://clerk.sous.example']);
        expect(body.resource_name).toBe('Soupson');
    });

    it('answers a request without a token with a 401 challenge', async () => {
        const res = await fetch(state.resourceUrl, {
            body: JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'tools/list' }),
            headers: {
                Accept: 'application/json, text/event-stream',
                'Content-Type': 'application/json',
            },
            method: 'POST',
        });
        expect(res.status).toBe(401);
        expect(res.headers.get('www-authenticate')).toContain(
            `resource_metadata="${state.base}/.well-known/oauth-protected-resource/mcp"`,
        );
        expect(res.headers.get('www-authenticate')).toContain('scope="profile"');
    });

    it('rejects a token Clerk does not accept', async () => {
        await expect(connect('oat_bad')).rejects.toThrow();
    });

    it('lists the tools', async () => {
        const client = await connect(GOOD_TOKEN);
        const { tools } = await client.listTools();
        expect(tools.map((t) => t.name)).toContain('whoami');
        await client.close();
    });

    it('whoami returns the live Clerk profile and households with member names', async () => {
        getUser.mockResolvedValue({
            firstName: 'Derek',
            fullName: 'Derek W',
            primaryEmailAddress: { emailAddress: 'new@example.com' },
            username: 'dw',
        });
        getUserListWithoutCount.mockResolvedValue({
            data: [
                { fullName: 'Sam Lee', id: 'user_2' },
                { fullName: null, id: 'user_3' },
            ],
        });
        prismaMock.user.findFirst.mockResolvedValue({
            aiEnabled: true,
            defaultHouseholdId: 2,
            email: 'cook@example.com',
            households: [
                {
                    id: 2,
                    members: [
                        { id: 'user_1', name: 'Cook' },
                        { id: 'user_2', name: 'Sam' },
                        { id: 'user_3', name: 'Pat' },
                    ],
                    name: 'Home',
                },
                { id: 5, members: [{ id: 'user_1', name: '' }], name: 'Cabin' },
            ],
            name: 'Cook',
        } as never);
        const client = await connect(GOOD_TOKEN);
        const result = await client.callTool({ arguments: {}, name: 'whoami' });
        expect(getUser).toHaveBeenCalledWith('user_1');
        expect(getUserListWithoutCount).toHaveBeenCalledWith({
            limit: 100,
            userId: ['user_2', 'user_3'],
        });
        expect(prismaMock.user.findFirst).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { deletedAt: null, demoExpiresAt: null, id: 'user_1' },
            }),
        );
        expect(result.isError).toBeFalsy();
        expect(result.structuredContent).toEqual({
            aiEnabled: true,
            defaultHouseholdId: 2,
            email: 'new@example.com',
            firstName: 'Derek',
            households: [
                {
                    id: 2,
                    isDefault: true,
                    members: [
                        { isYou: true, name: 'Derek W' },
                        { isYou: false, name: 'Sam Lee' },
                        { isYou: false, name: 'Pat' },
                    ],
                    name: 'Home',
                },
                {
                    id: 5,
                    isDefault: false,
                    members: [{ isYou: true, name: 'Derek W' }],
                    name: 'Cabin',
                },
            ],
            name: 'Derek W',
            username: 'dw',
        });
        await client.close();
    });

    it("whoami falls back to Soupson's copy when Clerk can't be reached", async () => {
        getUser.mockRejectedValue(new Error('clerk down'));
        getUserListWithoutCount.mockRejectedValue(new Error('clerk down'));
        prismaMock.user.findFirst.mockResolvedValue({
            aiEnabled: false,
            defaultHouseholdId: 2,
            email: 'cook@example.com',
            households: [
                {
                    id: 2,
                    members: [
                        { id: 'user_1', name: 'Cook' },
                        { id: 'user_2', name: '' },
                    ],
                    name: 'Home',
                },
            ],
            name: 'Cook',
        } as never);
        const client = await connect(GOOD_TOKEN);
        const result = await client.callTool({ arguments: {}, name: 'whoami' });
        expect(result.structuredContent).toMatchObject({
            email: 'cook@example.com',
            firstName: null,
            name: 'Cook',
            username: null,
        });
        expect(result.structuredContent).toMatchObject({
            households: [
                {
                    members: [
                        { isYou: true, name: 'Cook' },
                        { isYou: false, name: null },
                    ],
                },
            ],
        });
        await client.close();
    });

    it('whoami explains when the user has no Soupson account', async () => {
        prismaMock.user.findFirst.mockResolvedValue(null);
        const client = await connect(GOOD_TOKEN);
        const result = await client.callTool({ arguments: {}, name: 'whoami' });
        expect(result.isError).toBe(true);
        await client.close();
    });
});

describe('read tools', () => {
    const member = {
        defaultHouseholdId: 2,
        households: [
            { id: 2, name: 'Home' },
            { id: 5, name: 'Cabin' },
        ],
    };
    const pantry = [
        { id: 1, isInStock: true, isLow: false, name: 'chicken thighs' },
        { id: 2, isInStock: false, isLow: false, name: 'rice' },
    ];
    const recipe = (id: number, name: string, items: string[]) => ({
        id,
        ingredients: items.map((item, i) => ({
            id: id * 10 + i,
            item,
            optional: false,
            sentence: `1 ${item}`,
        })),
        lastMade: null,
        name,
        noSwaps: [],
        rating: 0,
        tags: [{ id: 1, name: 'dinner' }],
        timesMade: 0,
    });

    it('works on the default household, scoped to it', async () => {
        prismaMock.user.findFirst.mockResolvedValue(member as never);
        prismaMock.recipe.findMany.mockResolvedValue([
            recipe(1, 'Chicken &amp; rice', ['chicken thighs', 'rice']),
            recipe(2, 'Roast chicken', ['chicken thighs']),
        ] as never);
        prismaMock.pantryItem.findMany.mockResolvedValue(pantry as never);
        prismaMock.ingredientLink.findMany.mockResolvedValue([]);
        prismaMock.swapGroup.findMany.mockResolvedValue([]);

        const result = await call('search_recipes');
        expect(prismaMock.recipe.findMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: { deletedAt: null, householdId: 2 } }),
        );
        const body = result.structuredContent as {
            recipes: { canMakeNow: boolean; name: string }[];
        };
        expect(body.recipes).toEqual([
            expect.objectContaining({
                canMakeNow: false,
                have: 1,
                name: 'Chicken & rice',
                need: 2,
            }),
            expect.objectContaining({ canMakeNow: true, have: 1, name: 'Roast chicken', need: 1 }),
        ]);

        const makeable = await call('search_recipes', { canMakeNow: true, householdId: 5 });
        expect(prismaMock.recipe.findMany).toHaveBeenLastCalledWith(
            expect.objectContaining({ where: { deletedAt: null, householdId: 5 } }),
        );
        expect((makeable.structuredContent as { recipes: { name: string }[] }).recipes).toEqual([
            expect.objectContaining({ name: 'Roast chicken' }),
        ]);
    });

    it("refuses a household the user isn't in", async () => {
        prismaMock.user.findFirst.mockResolvedValue(member as never);
        const result = await call('get_pantry', { householdId: 9 });
        expect(result.isError).toBe(true);
        expect(prismaMock.pantryItem.findMany).not.toHaveBeenCalled();
    });

    it('get_pantry filters by stock and name', async () => {
        prismaMock.user.findFirst.mockResolvedValue(member as never);
        prismaMock.pantryItem.findMany.mockResolvedValue([
            { category: null, expiresAt: null, id: 1, isInStock: true, isLow: true, name: 'milk' },
        ] as never);
        prismaMock.itemCategory.findMany.mockResolvedValue([{ name: 'Dairy' }] as never);
        const result = await call('get_pantry', { filter: 'low', query: 'mil' });
        expect(result.structuredContent).toMatchObject({ categories: ['Dairy'] });
        expect(prismaMock.pantryItem.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: {
                    deletedAt: null,
                    isInStock: true,
                    isLow: true,
                    name: { contains: 'mil', mode: 'insensitive' },
                    pantry: { deletedAt: null, householdId: 2 },
                },
            }),
        );
        expect(result.structuredContent).toMatchObject({
            count: 1,
            items: [{ name: 'milk', status: 'low' }],
        });
    });

    it('get_recipe gives each ingredient its pantry status', async () => {
        prismaMock.user.findFirst.mockResolvedValue(member as never);
        prismaMock.recipe.findFirst.mockResolvedValue({
            ...recipe(1, 'Chicken and rice', ['chicken thighs', 'rice', 'saffron']),
            instructions: ['Cook.'],
        } as never);
        prismaMock.pantryItem.findMany.mockResolvedValue(pantry as never);
        prismaMock.ingredientLink.findMany.mockResolvedValue([]);
        prismaMock.swapGroup.findMany.mockResolvedValue([]);

        const result = await call('get_recipe', { recipeId: 1 });
        expect(prismaMock.recipe.findFirst).toHaveBeenCalledWith(
            expect.objectContaining({ where: { deletedAt: null, householdId: 2, id: 1 } }),
        );
        const body = result.structuredContent as {
            ingredients: { status: string }[];
            instructions: string[];
        };
        expect(body.ingredients.map((i) => i.status)).toEqual([
            'in_stock',
            'out_of_stock',
            'not_in_pantry',
        ]);
        expect(body.instructions).toEqual(['Cook.']);
    });

    it('get_recipe says what to use instead of a missing ingredient', async () => {
        prismaMock.user.findFirst.mockResolvedValue(member as never);
        prismaMock.recipe.findFirst.mockResolvedValue({
            ...recipe(1, 'Fried rice', ['vegetable oil']),
            instructions: ['Cook.'],
        } as never);
        prismaMock.pantryItem.findMany.mockResolvedValue([
            { id: 5, isInStock: true, isLow: false, name: 'peanut oil' },
        ] as never);
        prismaMock.ingredientLink.findMany.mockResolvedValue([]);
        prismaMock.swapGroup.findMany.mockResolvedValue([
            { id: 1, items: ['vegetable oil', 'peanut oil'], name: 'oils' },
        ] as never);

        const result = await call('get_recipe', { recipeId: 1 });
        expect(prismaMock.swapGroup.findMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: { householdId: 2 } }),
        );
        expect(result.structuredContent).toMatchObject({
            have: 1,
            ingredients: [
                {
                    status: 'not_in_pantry',
                    useInstead: { low: false, name: 'peanut oil', pantryItemId: 5 },
                },
            ],
            need: 1,
        });
    });

    it('get_recipe marks ingredients the recipe turned swaps off for', async () => {
        prismaMock.user.findFirst.mockResolvedValue(member as never);
        prismaMock.recipe.findFirst.mockResolvedValue({
            ...recipe(1, 'Cake', ['Vegetable Oil', 'flour']),
            instructions: [],
            noSwaps: ['vegetable oil'],
        } as never);
        prismaMock.pantryItem.findMany.mockResolvedValue([
            { id: 5, isInStock: true, isLow: false, name: 'peanut oil' },
        ] as never);
        prismaMock.ingredientLink.findMany.mockResolvedValue([]);
        prismaMock.swapGroup.findMany.mockResolvedValue([
            { id: 1, items: ['vegetable oil', 'peanut oil'], name: 'oils' },
        ] as never);

        const result = await call('get_recipe', { recipeId: 1 });
        expect(result.structuredContent).toMatchObject({
            ingredients: [{ swapsOff: true, useInstead: null }, { swapsOff: false }],
        });
    });

    it("get_recipe says when there's no such recipe", async () => {
        prismaMock.user.findFirst.mockResolvedValue(member as never);
        prismaMock.recipe.findFirst.mockResolvedValue(null);
        const result = await call('get_recipe', { recipeId: 99 });
        expect(result.isError).toBe(true);
    });

    it('get_shopping_list groups items by category', async () => {
        prismaMock.user.findFirst.mockResolvedValue(member as never);
        prismaMock.pantryItem.findMany.mockResolvedValue([
            { category: { name: 'Produce', sortOrder: 1 }, id: 1, name: 'limes', quantity: '3' },
            { category: null, id: 2, name: 'foil', quantity: null },
            {
                category: { name: 'Produce', sortOrder: 1 },
                id: 3,
                name: 'cilantro',
                quantity: null,
            },
        ] as never);
        const result = await call('get_shopping_list');
        expect(prismaMock.pantryItem.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: {
                    deletedAt: null,
                    isInShoppingList: true,
                    pantry: { deletedAt: null, householdId: 2 },
                },
            }),
        );
        expect(result.structuredContent).toMatchObject({
            count: 3,
            groups: [
                {
                    category: 'Produce',
                    items: [{ name: 'cilantro' }, { name: 'limes', quantity: '3' }],
                },
                { category: 'Other', items: [{ name: 'foil' }] },
            ],
        });
    });

    it('get_meal_plan lists dated days in order, any-time apart, within the range', async () => {
        prismaMock.user.findFirst.mockResolvedValue(member as never);
        const day = (id: number, date: null | string, recipes: { id: number; name: string }[]) => ({
            date: date ? new Date(`${date}T00:00:00.000Z`) : null,
            id,
            meals: [],
            recipes: recipes.map((r) => ({ ...r, deletedAt: null })),
        });
        prismaMock.plan.findFirst.mockResolvedValue({
            planDays: [
                day(1, null, [{ id: 7, name: 'Tacos' }]),
                day(2, '2026-12-20', [{ id: 8, name: 'Soup' }]),
                day(3, '2026-12-18', [{ id: 9, name: 'Pasta' }]),
                day(4, '2026-12-10', [{ id: 10, name: 'Old' }]),
                day(5, '2026-12-19', []),
            ],
        } as never);
        const result = await call('get_meal_plan', { from: '2026-12-18' });
        expect(result.structuredContent).toMatchObject({
            anyTime: {
                meals: [],
                recipes: [{ id: 7, name: 'Tacos', planDayId: expect.any(Number) }],
            },
            days: [
                { date: '2026-12-18', recipes: [{ name: 'Pasta' }] },
                { date: '2026-12-20', recipes: [{ name: 'Soup' }] },
            ],
        });
    });
});
