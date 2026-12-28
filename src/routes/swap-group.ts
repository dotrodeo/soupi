import { Router } from 'express';
import { z } from 'zod';

import { handle, parseBody } from '../middleware/handle';
import requireAuth from '../middleware/require-auth';
import { withHousehold } from '../middleware/with-household';
import { SetRecipeSwapSchema, UpsertSwapGroupSchema } from '../schemas';
import * as swapService from '../services/swap-group';

const router = Router();
const prefix = '/household/:householdId/swap-groups';
const Id = z.coerce.number().int().positive();

router.get(
    prefix,
    requireAuth(),
    withHousehold(),
    handle((req) => swapService.listSwapGroups(req.household.id)),
);

router.post(
    prefix,
    requireAuth(),
    withHousehold(),
    handle((req, res) => {
        const body = parseBody(res, UpsertSwapGroupSchema, req.body);
        if (!body) return;
        return swapService.upsertSwapGroup(req.household.id, body);
    }),
);

router.delete(
    `${prefix}/:id`,
    requireAuth(),
    withHousehold(),
    handle((req, res) => {
        const id = Id.safeParse(req.params.id);
        if (!id.success) {
            res.status(400).json({ error: 'Invalid id' });
            return;
        }
        return swapService.deleteSwapGroup(req.household.id, id.data);
    }),
);

router.put(
    '/household/:householdId/recipes/:id/swaps',
    requireAuth(),
    withHousehold(),
    handle((req, res) => {
        const id = Id.safeParse(req.params.id);
        if (!id.success) {
            res.status(400).json({ error: 'Invalid id' });
            return;
        }
        const body = parseBody(res, SetRecipeSwapSchema, req.body);
        if (!body) return;
        return swapService.setRecipeSwap(req.household.id, id.data, body);
    }),
);

export default router;
