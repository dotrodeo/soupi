import { clerkClient } from '@clerk/express';
import { Router } from 'express';

import { isDemoUserId } from '../../utils/demo-token';
import { currentUserId } from '../middleware/auth';
import { handle, parseBody } from '../middleware/handle';
import requireAuth from '../middleware/require-auth';
import { UpdateUserSchema } from '../schemas';
import * as householdService from '../services/household';
import * as userService from '../services/user';

const router = Router();

router.get(
    '/',
    requireAuth(),
    handle(async (req, res) => {
        const userId = currentUserId(req);
        const user = await userService.getById(userId!);
        // The client (and sous-swift) treat a thrown/4xx GET /user as "not synced
        // yet" and fall back to POST /user/sync. Returning null here is a 200 with
        // an empty body, so that fallback never fires and a first-time user is
        // left with no household.
        if (!user) {
            res.status(404).json({ error: 'User not found' });
            return;
        }
        return user;
    }),
);

router.post(
    '/',
    requireAuth(),
    handle(async (req, res) => {
        const userId = currentUserId(req);
        const body = parseBody(res, UpdateUserSchema, req.body);
        if (!body) return;
        return userService.updateUser(userId!, body);
    }),
);

router.post(
    '/sync',
    requireAuth(),
    handle(async (req, res) => {
        const userId = currentUserId(req);
        // Demo users aren't Clerk users; POST /demo created them already.
        if (isDemoUserId(userId)) {
            res.status(403).json({ error: 'Not available in the demo' });
            return;
        }
        const user = await clerkClient.users.getUser(userId!);
        return userService.sync(user);
    }),
);

// Our data first: if Clerk then fails, the person is still signed in and can try again.
router.delete(
    '/',
    requireAuth(),
    handle(async (req, res) => {
        const userId = currentUserId(req)!;
        if (isDemoUserId(userId)) {
            res.status(403).json({ error: 'Not available in the demo' });
            return;
        }
        await householdService.deleteUser(userId);
        try {
            await clerkClient.users.deleteUser(userId);
        } catch (error) {
            // Already gone, from an earlier try.
            if ((error as { status?: number }).status !== 404) throw error;
        }
        // Another of their devices may have asked for the user meanwhile, which makes a new one.
        await householdService.deleteUser(userId);
    }),
);

export default router;
