// Meal ideas from the pantry: AI, so behind the user's aiEnabled flag.
import { Router } from 'express';

import { handle, parseBody } from '../middleware/handle';
import requireAiAccess from '../middleware/require-ai-access';
import requireAuth from '../middleware/require-auth';
import { withHousehold } from '../middleware/with-household';
import { DismissMealIdeaSchema, MealIdeasRequestSchema } from '../schemas';
import * as mealIdeas from '../services/meal-ideas';

const router = Router();
const prefix = '/household/:householdId/meal-ideas';

router.post(
    prefix,
    requireAuth(),
    withHousehold(),
    requireAiAccess({ metered: true }),
    handle((req, res) => {
        if (!process.env.ANTHROPIC_API_KEY) {
            res.status(503).json({ error: 'Meal ideas are not configured on this server' });
            return;
        }
        const body = parseBody(res, MealIdeasRequestSchema, req.body ?? {});
        if (!body) return;
        return mealIdeas.getIdeas(req.household.id, body);
    }),
);

router.post(
    `${prefix}/dismissals`,
    requireAuth(),
    withHousehold(),
    requireAiAccess(),
    handle(async (req, res) => {
        const body = parseBody(res, DismissMealIdeaSchema, req.body);
        if (!body) return;
        await mealIdeas.dismissIdea(req.household.id, body.name);
    }),
);

export default router;
