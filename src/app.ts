import cors from 'cors';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import path from 'path';
import pinoHttp from 'pino-http';

import logger from '../utils/logger';
import { authenticate } from './middleware/auth';
import categoryRoutes from './routes/category';
import demoRoutes from './routes/demo';
import docsRoutes from './routes/docs';
import eventRoutes from './routes/events';
import healthRoutes from './routes/health';
import householdRoutes from './routes/household';
import ingredientLinkRoutes from './routes/ingredient-link';
import { mcpRoutes } from './routes/mcp';
import mealRoutes from './routes/meal';
import mealIdeaRoutes from './routes/meal-ideas';
import metaRoutes from './routes/meta';
import pantryRoutes from './routes/pantry';
import planRoutes from './routes/plan';
import pushRoutes from './routes/push';
import recipeRoutes from './routes/recipe';
import shoppingListRoutes from './routes/shopping-list';
import swapGroupRoutes from './routes/swap-group';
import timerRoutes from './routes/timers';
import userRoutes from './routes/user';

const app = express();

// Behind the Cloudflare Tunnel / reverse proxy, trust one hop so req.ip and
// rate limiting key off the real client IP (via X-Forwarded-For).
app.set('trust proxy', 1);

// Health check before auth/parsing middleware: it reflects the app's own health
// (DB connectivity) and must work even if Clerk is down or misconfigured.
app.use('/health', healthRoutes);

// General rate limit for all other routes
const generalRateLimit = rateLimit({
    legacyHeaders: false,
    limit: 600,
    message: { error: 'Too many requests, please try again later.' },
    standardHeaders: 'draft-8',
    windowMs: 15 * 60 * 1000,
});

// Recipe import loads the page in Chromium and calls OpenAI, so it gets a strict
// limit of its own (cost protection) on top of the general one.
const recipeImportRateLimit = rateLimit({
    legacyHeaders: false,
    limit: 10,
    message: { error: 'Too many recipe imports, please try again later.' },
    standardHeaders: 'draft-8',
    windowMs: 15 * 60 * 1000,
});

// Meal ideas call Claude: a strict limit of their own too (cost protection).
const mealIdeasRateLimit = rateLimit({
    legacyHeaders: false,
    limit: 20,
    message: { error: 'Too many meal idea requests, please try again later.' },
    standardHeaders: 'draft-8',
    windowMs: 15 * 60 * 1000,
});

// Join codes are short enough to guess with enough tries, so wrong ones are limited.
const joinRateLimit = rateLimit({
    legacyHeaders: false,
    limit: 10,
    message: { error: 'Too many tries, please try again later.' },
    skipSuccessfulRequests: true,
    standardHeaders: 'draft-8',
    windowMs: 15 * 60 * 1000,
});

// Each demo creates a household full of sample data: a few per visitor.
const demoRateLimit = rateLimit({
    legacyHeaders: false,
    limit: 5,
    message: { error: 'Too many demos, please try again later.' },
    standardHeaders: 'draft-8',
    windowMs: 60 * 60 * 1000,
});

// SSE streams reconnect over time (proxy timeouts, token refresh, network
// changes), so each reconnect would spend a general-API slot. Give them their
// own generous bucket so the live stream can't starve normal requests (or vice
// versa).
const streamRateLimit = rateLimit({
    legacyHeaders: false,
    limit: 300,
    message: { error: 'Too many requests, please try again later.' },
    standardHeaders: 'draft-8',
    windowMs: 15 * 60 * 1000,
});

// Restrict CORS to an allowlist when CORS_ORIGINS is set; otherwise allow all (dev).
const corsOrigins = process.env.CORS_ORIGINS?.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

app.use(cors(corsOrigins?.length ? { origin: corsOrigins } : {}));
app.use(express.json());
app.use(pinoHttp({ logger }));

// MCP for AI assistants (routes/mcp.ts), when MCP_RESOURCE_URL is set. Ahead of
// authenticate(): it verifies Clerk OAuth access tokens itself, not session tokens.
const mcp = mcpRoutes({ limit: generalRateLimit });
if (mcp) app.use(mcp);

// Clerk, or a demo token (middleware/auth.ts). Clerk's debug output is verbose;
// it's on only with LOG_LEVEL=debug.
app.use(authenticate());
app.use(express.static(path.join(__dirname, 'public')));

app.use('/docs', docsRoutes);
app.use('/meta', metaRoutes);
app.use('/events', streamRateLimit, eventRoutes);
app.use('/demo', demoRateLimit, demoRoutes);
app.use('/user', generalRateLimit, userRoutes);
app.use('/push', generalRateLimit, pushRoutes);
app.use('/timers', generalRateLimit, timerRoutes);

// Household data routes. Limiters are applied once, ahead of the routers: a limiter
// mounted with each router would count a request once per router it passes through.
app.use(
    ['/household/:householdId/recipes/scrape', '/household/:householdId/recipes/from-url'],
    recipeImportRateLimit,
);
app.use('/household/:householdId/meal-ideas', mealIdeasRateLimit);
app.use('/household/:householdId/join', joinRateLimit);
app.use('/household', generalRateLimit);
app.use(
    householdRoutes,
    recipeRoutes,
    pantryRoutes,
    shoppingListRoutes,
    ingredientLinkRoutes,
    swapGroupRoutes,
    categoryRoutes,
    planRoutes,
    mealRoutes,
    mealIdeaRoutes,
);

export default app;
