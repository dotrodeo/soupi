import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { useMcpServer } from '../unit/mcp/harness';

// The MCP tag tools end to end against a real Postgres: the unique tag names, the
// recipe-tag join table, and that a refused change leaves everything as it was.
const { default: prisma } = await import('../../prisma');
const sse = await import('../../utils/sse');
const { call } = useMcpServer();

let home: number;
let theirs: { recipe: number; tag: number };
let soup: number;
let cake: number;

const tagsOf = async (id: number) =>
    (await prisma.recipe.findUniqueOrThrow({ include: { tags: true }, where: { id } })).tags
        .map((t) => t.name)
        .sort();
const tagNamed = (name: string) =>
    prisma.recipeTag.findFirst({ where: { householdId: home, name } });
const addRecipe = async (householdId: number, name: string, tags: string[] = []) => {
    const recipe = await prisma.recipe.create({
        data: {
            householdId,
            instructions: [],
            name,
            tags: {
                connectOrCreate: tags.map((t) => ({
                    create: { householdId, name: t },
                    where: { householdId_name: { householdId, name: t } },
                })),
            },
        },
    });
    return recipe.id;
};

beforeEach(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE "Household", "User" RESTART IDENTITY CASCADE');
    const ours = await prisma.household.create({ data: { name: 'Home' } });
    home = ours.id;
    await prisma.user.create({
        data: {
            clerkId: 'user_1',
            defaultHouseholdId: home,
            email: 'cook@example.com',
            households: { connect: { id: home } },
            id: 'user_1',
        },
    });
    soup = await addRecipe(home, 'Soup', ['Dinner', 'easy']);
    cake = await addRecipe(home, 'Cake', ['dessert']);
    const other = await prisma.household.create({ data: { name: 'Theirs' } });
    const recipe = await addRecipe(other.id, 'Stew', ['secret']);
    const tag = await prisma.recipeTag.findFirstOrThrow({ where: { householdId: other.id } });
    theirs = { recipe, tag: tag.id };
});
afterAll(() => prisma.$disconnect());

describe('get_tags', () => {
    it("lists only the household's tags, counting live recipes", async () => {
        await prisma.recipe.update({ data: { deletedAt: new Date() }, where: { id: cake } });
        const { structuredContent } = await call('get_tags');
        expect(
            (structuredContent as { tags: { name: string; recipeCount: number }[] }).tags
                .map((t) => [t.name, t.recipeCount])
                .sort(),
        ).toEqual([
            ['Dinner', 1],
            ['dessert', 0],
            ['easy', 1],
        ]);
    });
});

describe('create_tag', () => {
    it('saves a tidy name, and reuses an existing tag whatever its case', async () => {
        const made = await call('create_tag', { name: '  Week  Night ' });
        expect(made.structuredContent).toMatchObject({
            created: true,
            tag: { name: 'week night' },
        });
        const again = await call('create_tag', { name: 'dinner' });
        expect(again.structuredContent).toMatchObject({ created: false, tag: { name: 'Dinner' } });
        expect(await tagNamed('dinner')).toBeNull();
    });
});

describe('rename_tag', () => {
    it('renames the tag on its recipes, including a change of case only', async () => {
        const tag = (await tagNamed('Dinner'))!;
        await call('rename_tag', { name: 'dinner', tagId: tag.id });
        expect(await tagsOf(soup)).toEqual(['dinner', 'easy']);
        await call('rename_tag', { name: 'Supper', tagId: tag.id });
        expect(await tagsOf(soup)).toEqual(['easy', 'supper']);
    });

    it("refuses a name another tag has, and another household's tag", async () => {
        const easy = (await tagNamed('easy'))!;
        const taken = await call('rename_tag', { name: 'dinner', tagId: easy.id });
        expect(taken.isError).toBe(true);
        expect(JSON.stringify(taken.content)).toContain('Dinner');
        expect((await call('rename_tag', { name: 'mine', tagId: theirs.tag })).isError).toBe(true);
        expect(await tagsOf(soup)).toEqual(['Dinner', 'easy']);
        expect(await tagsOf(theirs.recipe)).toEqual(['secret']);
    });
});

describe('delete_tag', () => {
    it('refuses a tag in use unless told to, then keeps the recipe', async () => {
        const tagId = (await tagNamed('Dinner'))!.id;
        const refused = await call('delete_tag', { tagId });
        expect(refused.isError).toBe(true);
        expect(JSON.stringify(refused.content)).toContain('Soup');
        expect(await tagsOf(soup)).toEqual(['Dinner', 'easy']);

        const done = await call('delete_tag', { deleteEvenIfUsed: true, tagId });
        expect(done.structuredContent).toMatchObject({ removedFromRecipes: [{ name: 'Soup' }] });
        expect(await tagsOf(soup)).toEqual(['easy']);
    });

    it("refuses another household's tag", async () => {
        const result = await call('delete_tag', { deleteEvenIfUsed: true, tagId: theirs.tag });
        expect(result.isError).toBe(true);
        expect(await tagsOf(theirs.recipe)).toEqual(['secret']);
    });
});

describe('update_recipe_tags', () => {
    it('adds and removes on several recipes, keeping their other tags', async () => {
        const broadcast = vi.spyOn(sse, 'broadcast');
        const result = await call('update_recipe_tags', {
            add: ['dinner', 'Cozy', 'cozy'],
            recipeIds: [soup, cake],
            remove: ['EASY'],
        });
        expect(result.structuredContent).toMatchObject({ createdTags: ['cozy'] });
        expect(await tagsOf(soup)).toEqual(['Dinner', 'cozy']);
        expect(await tagsOf(cake)).toEqual(['Dinner', 'cozy', 'dessert']);
        // sous-web reloads recipes and tags on this event.
        expect(broadcast).toHaveBeenCalledWith(
            home,
            'recipe_update',
            'updateRecipeTags',
            expect.any(Function),
        );
        broadcast.mockRestore();
    });

    it('changes nothing when a recipe or a tag to remove is not found', async () => {
        const bad = [
            { add: ['cozy'], recipeIds: [soup, theirs.recipe] },
            { add: ['cozy'], recipeIds: [soup], remove: ['secret'] },
            { add: ['Easy'], recipeIds: [soup], remove: ['easy'] },
            { recipeIds: [soup] },
        ];
        for (const args of bad) {
            expect((await call('update_recipe_tags', args)).isError).toBe(true);
        }
        expect(await tagsOf(soup)).toEqual(['Dinner', 'easy']);
        expect(await tagsOf(theirs.recipe)).toEqual(['secret']);
        expect(await tagNamed('cozy')).toBeNull();
    });
});
