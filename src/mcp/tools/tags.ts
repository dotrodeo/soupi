// Tag tools: see, create, rename and delete the household's recipe tags, and add
// them to or remove them from recipes.
import type { McpServer } from '@modelcontextprotocol/server';

import { z } from 'zod';

import { NotFoundError } from '../../middleware/errors';
import {
    createRecipeTag,
    deleteRecipeTag,
    listRecipeTags,
    normalizeTagName,
    renameRecipeTag,
    TagNameTakenError,
    updateRecipeTags,
} from '../../services/recipe-tag';
import {
    DESTRUCTIVE,
    householdId,
    mcpUserId,
    READ_ONLY,
    resolveHousehold,
    run,
    ToolError,
    WRITE,
} from '../context';

const tagName = z.string().trim().min(1).max(50);
const tagId = z.number().int().positive().describe('A tag id from get_tags.');

export function registerTagTools(server: McpServer) {
    server.registerTool(
        'get_tags',
        {
            annotations: READ_ONLY,
            description:
                'The household’s recipe tags, with how many recipes have each. To see which recipes, use ' +
                'search_recipes with tag.',
            inputSchema: z.object({ householdId }),
            title: 'Get tags',
        },
        (args, ctx) =>
            run(async () => {
                const household = await resolveHousehold(mcpUserId(ctx), args.householdId);
                const tags = await listRecipeTags(household.id);
                return {
                    household,
                    tags: tags.map((t) => ({
                        id: t.id,
                        name: t.name,
                        recipeCount: t.recipes.length,
                    })),
                };
            }),
    );

    server.registerTool(
        'create_tag',
        {
            annotations: WRITE,
            description:
                'Create a recipe tag without putting it on a recipe yet. To tag recipes, go straight to ' +
                'update_recipe_tags, which creates tags that don’t exist. Names are saved lowercase; if the ' +
                'household already has the tag, that one is returned.',
            inputSchema: z.object({
                householdId,
                name: tagName.describe('e.g. "weeknight".'),
            }),
            title: 'Create tag',
        },
        (args, ctx) =>
            run(async () => {
                const household = await resolveHousehold(mcpUserId(ctx), args.householdId);
                const { created, tag } = await createRecipeTag(household.id, args.name);
                return { created, household, tag: { id: tag.id, name: tag.name } };
            }),
    );

    server.registerTool(
        'rename_tag',
        {
            annotations: WRITE,
            description:
                'Rename a recipe tag everywhere: every recipe that has it shows the new name. Refuses a name ' +
                'another tag has; to combine two tags, move the recipes with update_recipe_tags and then ' +
                'delete_tag the old one.',
            inputSchema: z.object({
                householdId,
                name: tagName.describe('The new name. Saved lowercase.'),
                tagId,
            }),
            title: 'Rename tag',
        },
        (args, ctx) =>
            run(async () => {
                const household = await resolveHousehold(mcpUserId(ctx), args.householdId);
                try {
                    const tag = await renameRecipeTag(household.id, args.tagId, args.name);
                    return { household, tag: { id: tag.id, name: tag.name } };
                } catch (error) {
                    if (!(error instanceof TagNameTakenError)) throw error;
                    throw new ToolError(
                        `${household.name} already has a tag "${error.tag.name}" (id ${error.tag.id}). ` +
                            'To combine them, move the recipes with update_recipe_tags, then delete_tag this one.',
                    );
                }
            }),
    );

    server.registerTool(
        'delete_tag',
        {
            annotations: DESTRUCTIVE,
            description:
                'Delete a recipe tag from the household. The recipes stay. To take a tag off some recipes ' +
                'only, use update_recipe_tags. Refuses when recipes have the tag, unless deleteEvenIfUsed is ' +
                'true. There is no undo, so confirm with the user first.',
            inputSchema: z.object({
                deleteEvenIfUsed: z
                    .boolean()
                    .optional()
                    .describe(
                        'Delete it although recipes have it; they lose the tag. Default false.',
                    ),
                householdId,
                tagId,
            }),
            title: 'Delete tag',
        },
        (args, ctx) =>
            run(async () => {
                const household = await resolveHousehold(mcpUserId(ctx), args.householdId);
                const tag = (await listRecipeTags(household.id)).find((t) => t.id === args.tagId);
                if (!tag) throw new NotFoundError(`No tag ${args.tagId} in ${household.name}.`);
                if (!args.deleteEvenIfUsed && tag.recipes.length > 0) {
                    throw new ToolError(
                        `"${tag.name}" is on ${tag.recipes.length} recipe(s): ` +
                            `${tag.recipes.map((r) => r.name).join(', ')}. To delete it anyway, pass ` +
                            'deleteEvenIfUsed.',
                    );
                }
                await deleteRecipeTag(household.id, tag.id);
                return {
                    deleted: { id: tag.id, name: tag.name },
                    household,
                    removedFromRecipes: tag.recipes,
                };
            }),
    );

    server.registerTool(
        'update_recipe_tags',
        {
            annotations: WRITE,
            description:
                'Add tags to and remove tags from one or more recipes. Their other tags stay as they are. ' +
                'Check get_tags first and reuse a tag that fits; a tag to add that doesn’t exist is created. ' +
                'If a recipe or a tag to remove isn’t found, nothing changes.',
            inputSchema: z.object({
                add: z
                    .array(tagName)
                    .max(20)
                    .optional()
                    .describe('Tag names to add, e.g. ["dinner", "vegetarian"].'),
                householdId,
                recipeIds: z
                    .array(z.number().int().positive())
                    .min(1)
                    .max(100)
                    .describe('Recipe ids from search_recipes.'),
                remove: z.array(tagName).max(20).optional().describe('Tag names to remove.'),
            }),
            title: 'Update recipe tags',
        },
        (args, ctx) =>
            run(async () => {
                const { add = [], recipeIds, remove = [] } = args;
                if (!add.length && !remove.length)
                    throw new ToolError('Nothing to change. Give tags to add or remove.');
                const removing = new Set(remove.map(normalizeTagName));
                const both = add.filter((name) => removing.has(normalizeTagName(name)));
                if (both.length)
                    throw new ToolError(`Can’t both add and remove: ${both.join(', ')}.`);
                const household = await resolveHousehold(mcpUserId(ctx), args.householdId);
                const { created, recipes } = await updateRecipeTags(household.id, {
                    add,
                    recipeIds,
                    remove,
                });
                return {
                    createdTags: created.map((t) => t.name),
                    household,
                    recipes: recipes.map((r) => ({
                        id: r.id,
                        name: r.name,
                        tags: r.tags.map((t) => t.name),
                    })),
                };
            }),
    );
}
