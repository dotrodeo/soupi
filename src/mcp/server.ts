// The Soupson MCP server: tools that let an AI assistant (Claude, ChatGPT, ...) read and
// change the signed-in user's Soupson data. Served at /mcp by routes/mcp.ts, one server
// per request (the 2026-07-28 MCP transport is stateless). Tools live in ./tools and
// use ./context for the caller, their household and result shapes.
import { McpServer } from '@modelcontextprotocol/server';

import PackageJson from '../../package.json';
import { registerAccountTools } from './tools/account';
import { registerCreateTools } from './tools/create';
import { registerIngredientMatchTools } from './tools/ingredient-matches';
import { registerMealTools } from './tools/meals';
import { registerPantryTools } from './tools/pantry';
import { registerPantryCleanupTools } from './tools/pantry-cleanup';
import { registerPantryEditTools } from './tools/pantry-edit';
import { registerPlanTools } from './tools/plan';
import { registerPlanEditTools } from './tools/plan-edit';
import { registerRecipeEditTools } from './tools/recipe-edit';
import { registerRecipeImportTools } from './tools/recipe-import';
import { registerRecipeTools } from './tools/recipes';
import { registerSwapTools } from './tools/swaps';
import { registerTagTools } from './tools/tags';

const INSTRUCTIONS =
    'Soupson is a shared household cooking app: saved recipes, a meal plan, a pantry and a shopping list. ' +
    'Tools work on the user’s default household unless given a householdId; whoami lists their households. ' +
    'To answer "what can I make", use search_recipes with canMakeNow, then get_recipe for the details. ' +
    'Changes are shared with everyone in the household, so confirm with the user before changing data.';

export function createMcpServer(): McpServer {
    const server = new McpServer(
        { name: 'sous', title: 'Soupson', version: PackageJson.version },
        { instructions: INSTRUCTIONS },
    );
    registerAccountTools(server);
    registerRecipeTools(server);
    registerPantryTools(server);
    registerPlanTools(server);
    registerPantryEditTools(server);
    registerPantryCleanupTools(server);
    registerPlanEditTools(server);
    registerRecipeImportTools(server);
    registerCreateTools(server);
    registerRecipeEditTools(server);
    registerMealTools(server);
    registerIngredientMatchTools(server);
    registerSwapTools(server);
    registerTagTools(server);
    return server;
}
