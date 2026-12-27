// The Sous MCP server: tools that let an AI assistant (Claude, ChatGPT, ...) read and
// change the signed-in user's Sous data. Served at /mcp by routes/mcp.ts, one server
// per request (the 2026-07-28 MCP transport is stateless). Tools live in ./tools and
// use ./context for the caller, their household and result shapes.
import { McpServer } from '@modelcontextprotocol/server';

import PackageJson from '../../package.json';
import { registerAccountTools } from './tools/account';
import { registerPantryTools } from './tools/pantry';
import { registerPlanTools } from './tools/plan';
import { registerRecipeTools } from './tools/recipes';

const INSTRUCTIONS =
    'Sous is a shared household cooking app: saved recipes, a meal plan, a pantry and a shopping list. ' +
    'Tools work on the user’s default household unless given a householdId; whoami lists their households. ' +
    'To answer "what can I make", use search_recipes with canMakeNow, then get_recipe for the details.';

export function createMcpServer(): McpServer {
    const server = new McpServer(
        { name: 'sous', title: 'Sous', version: PackageJson.version },
        { instructions: INSTRUCTIONS },
    );
    registerAccountTools(server);
    registerRecipeTools(server);
    registerPantryTools(server);
    registerPlanTools(server);
    return server;
}
