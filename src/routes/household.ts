import { Router } from 'express';

import { isDemoUserId } from '../../utils/demo-token';
import { handle, parseBody } from '../middleware/handle';
import requireAuth from '../middleware/require-auth';
import { withHousehold } from '../middleware/with-household';
import { JoinHouseholdSchema } from '../schemas';
import * as householdService from '../services/household';

const router = Router();

router.post(
    '/household/:householdId/join',
    requireAuth(),
    withHousehold(true),
    handle((req, res) => {
        const body = parseBody(res, JoinHouseholdSchema, req.body);
        if (!body) return;
        // Demo households are throwaway sandboxes: nobody joins one, and a demo
        // user can't join a real household.
        if (isDemoUserId(req.userId) || req.household.demoExpiresAt) {
            res.status(403).json({ error: 'Not available in the demo' });
            return;
        }
        return householdService.joinHousehold(req.userId, req.household.id, body.joinToken);
    }),
);

export default router;
