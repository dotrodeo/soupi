// Meal ideas (sous-web): the call to Claude. Kept apart from the rules in
// meal-ideas.ts so tests can replace it. The model only proposes dishes; the
// server decides which ones hold up against the real pantry.
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';

import logger from '../../utils/logger';

export const DEFAULT_MEAL_IDEAS_MODEL = 'claude-haiku-5-5';

const IdeaIngredientSchema = z.object({
    name: z.string(),
    optional: z.boolean(),
    /** The pantry item's id when source is "pantry", otherwise null. */
    pantryItemId: z.number().int().nullable(),
    source: z.enum(['pantry', 'staple', 'missing']),
});

const IdeaSchema = z.object({
    /** A main dish, or a side that goes with one. */
    course: z.enum(['main', 'side']),
    cuisine: z.string(),
    description: z.string(),
    ingredients: z.array(IdeaIngredientSchema),
    minutes: z.number().int(),
    name: z.string(),
});

const IdeasSchema = z.object({ ideas: z.array(IdeaSchema) });

export interface PromptInput {
    /** Dishes not to suggest: recent, saved, dismissed, already shown. */
    avoid: string[];
    count: number;
    pantry: { category: null | string; id: number; name: string; useSoon: boolean }[];
    /** Earlier candidates the server rejected, and why (on the retry). */
    rejected: { name: string; reason: string }[];
    staples: string[];
    steer: null | string;
}

export type RawIdea = z.infer<typeof IdeaSchema>;

// The same on every call, so it's cached.
const SYSTEM = `You suggest dinner ideas for a home cook from what is in their kitchen.

Rules:
- Suggest only real, established dishes a home cook would recognize by name and could find in a cookbook or on a recipe site ("chicken fried rice", "shakshuka", "pasta e fagioli"). Use the dish's common name. Never invent a combination and give it a descriptive name.
- For each dish, list its full set of essential ingredients as a cook would write them, not only what is available. Do not leave out an ingredient the dish needs to make it fit, and do not add a pantry item just because it is there.
- Tag each ingredient:
  - "pantry" with the pantryItemId of the pantry item that provides it,
  - "staple" if it is one of the listed staples (pantryItemId null),
  - "missing" if neither (pantryItemId null).
- Mark garnishes and nice-to-have extras optional: true. An ingredient the dish is not itself without is never optional.
- Only suggest dishes where every non-optional ingredient is "pantry" or "staple".
- Mostly main dishes, plus a few sides (vegetables, salads, starches, breads) that would go with a main. Mark each course "main" or "side". A side is still a named, established dish ("garlic green beans", "cucumber salad", "cilantro lime rice").
- Vary cuisine and effort across the list. Favour items marked "use soon" only when they are marked.
- description: one short sentence. minutes: a realistic total time.`;

let client: Anthropic | null = null;

/** Asks the model for candidate dishes. Returns [] when it declines. */
export async function generateIdeas(input: PromptInput): Promise<RawIdea[]> {
    client ??= new Anthropic();
    const response = await client.messages.parse({
        max_tokens: 16000,
        messages: [{ content: userPrompt(input), role: 'user' }],
        model: process.env.MEAL_IDEAS_MODEL || DEFAULT_MEAL_IDEAS_MODEL,
        output_config: { effort: 'low', format: zodOutputFormat(IdeasSchema) },
        system: [{ cache_control: { type: 'ephemeral' }, text: SYSTEM, type: 'text' }],
    });
    if (response.stop_reason === 'refusal') {
        logger.warn({ stopDetails: response.stop_details }, 'Meal ideas: model declined');
        return [];
    }
    logger.info({ usage: response.usage }, 'Meal ideas generated');
    return response.parsed_output?.ideas ?? [];
}

function userPrompt(input: PromptInput): string {
    const pantry = input.pantry
        .map(
            (item) =>
                `- id ${item.id}: ${item.name}` +
                (item.category ? ` (${item.category})` : '') +
                (item.useSoon ? ' [use soon]' : ''),
        )
        .join('\n');
    const lines = [
        `Pantry items in stock:\n${pantry}`,
        `Staples (always available): ${input.staples.join(', ')}`,
    ];
    if (input.avoid.length) lines.push(`Don't suggest these: ${input.avoid.join('; ')}`);
    if (input.rejected.length) {
        const rejected = input.rejected.map((r) => `${r.name} (${r.reason})`).join('; ');
        lines.push(`These earlier suggestions didn't work: ${rejected}`);
    }
    if (input.steer) lines.push(`The cook asked for: ${input.steer}`);
    lines.push(`Suggest ${input.count} dishes.`);
    return lines.join('\n\n');
}
