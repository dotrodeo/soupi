import 'dotenv/config';
import { z } from 'zod';

const EnvSchema = z.object({
    // Optional: meal ideas (Claude). Without it the meal-ideas routes answer 503.
    ANTHROPIC_API_KEY: z.string().min(1).optional(),
    // Web push for timer alerts: all three set turns it on (services/push-sender.ts).
    APP_URL: z.string().url().optional(),
    CLERK_PUBLISHABLE_KEY: z.string().min(1),
    CLERK_SECRET_KEY: z.string().min(1),
    DATABASE_URL: z.string().url(),
    // Optional: "try the demo" (POST /demo). Signs demo tokens; at least 32 characters.
    DEMO_TOKEN_SECRET: z.string().min(32).optional(),
    HOST: z.string().default('0.0.0.0'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    // Optional: the MCP endpoint's public URL (https://<api host>/mcp). Set, it turns
    // MCP on (routes/mcp.ts); the Clerk instance must have it registered as an MCP server.
    MCP_RESOURCE_URL: z.string().url().optional(),
    // The model meal ideas use; change it to step up (claude-sonnet-5-5, claude-opus-5-5).
    MEAL_IDEAS_MODEL: z.string().min(1).default('claude-haiku-5-5'),
    NLP_PARSER_PATH: z.string().min(1).optional(),
    NLP_PYTHON_PATH: z.string().min(1).optional(),
    // Optional: the recipe importer's AI fallback, for pages its rules can't read.
    OPENAI_API_KEY: z.string().min(1).optional(),
    PORT: z.coerce.number().int().positive().default(3000),
    VAPID_PRIVATE_KEY: z.string().min(1).optional(),
    VAPID_PUBLIC_KEY: z.string().min(1).optional(),
});

const result = EnvSchema.safeParse(process.env);

if (!result.success) {
    const missing = Object.keys(result.error.flatten().fieldErrors).join(', ');
    throw new Error(`Missing or invalid environment variables: ${missing}`);
}

export const env = result.data;
