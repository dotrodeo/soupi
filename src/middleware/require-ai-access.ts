import { getAuth } from '@clerk/express';
import { NextFunction, Request, Response } from 'express';

import prisma from '../../prisma';

/** Whether this user may use AI features. Off unless an admin turned it on
 *  (scripts/set-ai-access.ts); it's per user, so joining a household doesn't grant it. */
export async function hasAiAccess(userId: null | string | undefined): Promise<boolean> {
    if (!userId) return false;
    const user = await prisma.user.findUnique({
        select: { aiEnabled: true },
        where: { id: userId },
    });
    return user?.aiEnabled === true;
}

/** Refuses AI routes (403) to users without AI access. Put it after
 *  requireAuth() and withHousehold(). */
export default function requireAiAccess() {
    return async (req: Request, res: Response, next: NextFunction) => {
        const { userId } = getAuth(req);
        if (!(await hasAiAccess(userId))) {
            res.status(403).json({ error: 'AI features are not enabled for this account' });
            return;
        }
        next();
    };
}
