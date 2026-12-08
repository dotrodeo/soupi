// "Try the demo": a throwaway household with sample data, no account needed
// (services/demo.ts). Off unless DEMO_TOKEN_SECRET is set.
import { Router } from 'express';

import { demoSecret } from '../../utils/demo-token';
import { handle } from '../middleware/handle';
import { createDemo, DemoCapacityError, demoToday } from '../services/demo';

const router = Router();

router.post(
    '/',
    handle(async (req, res) => {
        const secret = demoSecret();
        if (!secret) {
            res.status(404).json({ error: 'The demo is not available on this server' });
            return;
        }
        try {
            const demo = await createDemo(secret, demoToday(req.body?.today));
            return { expiresAt: demo.expiresAt, token: demo.token };
        } catch (err) {
            if (err instanceof DemoCapacityError) {
                res.status(503).json({ error: 'The demo is busy, please try again later' });
                return;
            }
            throw err;
        }
    }),
);

export default router;
