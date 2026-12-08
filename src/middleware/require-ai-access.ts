import { NextFunction, Request, Response } from 'express';

import prisma from '../../prisma';
import { isDemoUserId } from '../../utils/demo-token';
import { currentUserId } from './auth';

/** How many meal idea requests one demo session may make (each one calls Claude). */
export const DEMO_AI_LIMIT = 5;
const demoAiUse = new Map<string, number>();

/** Whether this user may use AI features. Off unless an admin turned it on
 *  (scripts/set-ai-access.ts); it's per user, so joining a household doesn't grant it.
 *  Demo users never pass this check: their metered meal ideas go through
 *  requireAiAccess() instead, and recipe import never uses AI for them. */
export async function hasAiAccess(userId: null | string | undefined): Promise<boolean> {
    if (!userId || isDemoUserId(userId)) return false;
    const user = await prisma.user.findUnique({
        select: { aiEnabled: true },
        where: { id: userId },
    });
    return user?.aiEnabled === true;
}

/** Refuses AI routes (403) to users without AI access. Put it after
 *  requireAuth() and withHousehold(). Demo users may make DEMO_AI_LIMIT `metered`
 *  requests (429 after that); their unmetered ones (dismissals) are free. */
export default function requireAiAccess({ metered = false }: { metered?: boolean } = {}) {
    return async (req: Request, res: Response, next: NextFunction) => {
        const userId = currentUserId(req);
        if (userId && isDemoUserId(userId)) {
            const used = demoAiUse.get(userId) ?? 0;
            if (metered && used >= DEMO_AI_LIMIT) {
                res.status(429).json({ error: 'The demo has used up its meal ideas' });
                return;
            }
            if (metered) demoAiUse.set(userId, used + 1);
            next();
            return;
        }
        if (!(await hasAiAccess(userId))) {
            res.status(403).json({ error: 'AI features are not enabled for this account' });
            return;
        }
        next();
    };
}

/** Forgets demo AI usage (tests, and demo cleanup). */
export function resetDemoAiUse(userId?: string): void {
    if (userId) demoAiUse.delete(userId);
    else demoAiUse.clear();
}
