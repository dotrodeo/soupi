import { Router } from 'express';

import { isDemoUserId } from '../../utils/demo-token';
import { handle, parseBody } from '../middleware/handle';
import requireAuth from '../middleware/require-auth';
import { withHousehold } from '../middleware/with-household';
import { JoinHouseholdSchema } from '../schemas';
import * as householdService from '../services/household';

const router = Router();

// The code alone says which household. The path's id is the one the user is in now: that's
// what the apps send, since someone joining only has a code.
router.post(
    '/household/:householdId/join',
    requireAuth(),
    withHousehold(true),
    handle((req, res) => {
        const body = parseBody(res, JoinHouseholdSchema, req.body);
        if (!body) return;
        if (isDemoUserId(req.userId)) {
            res.status(403).json({ error: 'Not available in the demo' });
            return;
        }
        return householdService.joinHousehold(req.userId, body.joinToken);
    }),
);

router.post(
    '/household/:householdId/leave',
    requireAuth(),
    withHousehold(),
    handle(async (req, res) => {
        if (isDemoUserId(req.userId)) {
            res.status(403).json({ error: 'Not available in the demo' });
            return;
        }
        const left = await householdService.leaveHousehold(req.userId, req.household.id);
        if (!left) {
            res.status(409).json({ error: 'You are the only one in your only household' });
            return;
        }
        return left;
    }),
);

export default router;
