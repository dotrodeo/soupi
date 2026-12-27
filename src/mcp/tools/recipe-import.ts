// import_recipe: save a recipe from a web page, as the app's import does.
import type { McpServer } from '@modelcontextprotocol/server';

import { z } from 'zod';

import { hasAiAccess } from '../../middleware/require-ai-access';
import { createRecipeFromUrl } from '../../services/recipe';
import { householdId, mcpUserId, resolveHousehold, run, ToolError } from '../context';

// The HTTP route limits imports per IP (app.ts), but every MCP call comes from the
// assistant's servers, so this limits them per user instead: same budget.
const IMPORT_LIMIT = 10;
const IMPORT_WINDOW_MS = 15 * 60 * 1000;
const recentImports = new Map<string, number[]>();

export function registerRecipeImportTools(server: McpServer) {
    server.registerTool(
        'import_recipe',
        {
            annotations: {
                destructiveHint: false,
                idempotentHint: false,
                openWorldHint: true,
                readOnlyHint: false,
            },
            description:
                'Save a recipe from a web page (a recipe site, blog post, TikTok or Instagram post) to the ' +
                'household’s recipes, as the app’s import does. Returns the new recipe’s id and what was read. ' +
                'Takes a few seconds: it loads the page in a browser.',
            inputSchema: z.object({
                householdId,
                url: z.string().url().max(2000).describe('The page’s http(s) URL.'),
            }),
            title: 'Import recipe from URL',
        },
        (args, ctx) =>
            run(async () => {
                const userId = mcpUserId(ctx);
                const household = await resolveHousehold(userId, args.householdId);
                if (!/^https?:\/\//i.test(args.url))
                    throw new ToolError('Only http and https URLs can be imported.');
                takeImportSlot(userId);
                let recipe;
                try {
                    recipe = await createRecipeFromUrl(household.id, args.url, {
                        allowAi: await hasAiAccess(userId),
                    });
                } catch (error) {
                    if (
                        error instanceof Error &&
                        error.message === 'Failed to scrape recipe from URL'
                    ) {
                        throw new ToolError('No recipe could be read from that page.');
                    }
                    throw error;
                }
                return {
                    household,
                    recipe: {
                        id: recipe.id,
                        ingredients: recipe.ingredients.map((i) => i.sentence),
                        instructionCount: Array.isArray(recipe.instructions)
                            ? recipe.instructions.length
                            : 0,
                        name: recipe.name,
                        source: recipe.source,
                    },
                };
            }),
    );
}

/** Counts an import for the user, or throws when they're over the limit. */
export function takeImportSlot(userId: string, now = Date.now()): void {
    const recent = (recentImports.get(userId) ?? []).filter((t) => now - t < IMPORT_WINDOW_MS);
    if (recent.length >= IMPORT_LIMIT) {
        throw new ToolError('Too many recipe imports in the last 15 minutes. Try again later.');
    }
    recentImports.set(userId, [...recent, now]);
}
