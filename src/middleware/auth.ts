import { clerkMiddleware, getAuth } from '@clerk/express';
import { NextFunction, Request, Response } from 'express';

import { DEMO_TOKEN_PREFIX, demoSecret, verifyDemoToken } from '../../utils/demo-token';

/**
 * Authenticates each request: a demo token (utils/demo-token.ts) names a demo user
 * and skips Clerk; anything else goes through Clerk as before. A demo token that
 * doesn't verify, or any demo token while demos are off, is a 401.
 */
export function authenticate() {
    const clerk = clerkMiddleware({ debug: process.env.LOG_LEVEL === 'debug' });
    return (req: Request, res: Response, next: NextFunction) => {
        const token = bearerToken(req);
        if (token?.startsWith(DEMO_TOKEN_PREFIX)) {
            const secret = demoSecret();
            const userId = secret ? verifyDemoToken(token, secret) : null;
            if (!userId) {
                res.status(401).json({ error: 'Demo session expired' });
                return;
            }
            req.demoUserId = userId;
            next();
            return;
        }
        return clerk(req, res, next);
    };
}

/** The signed-in user's id: the demo user's, or Clerk's. Null when signed out. */
export function currentUserId(req: Request): null | string {
    if (req.demoUserId) return req.demoUserId;
    return getAuth(req).userId ?? null;
}

function bearerToken(req: Request): null | string {
    const header = req.headers?.authorization;
    if (!header?.startsWith('Bearer ')) return null;
    return header.slice('Bearer '.length).trim();
}
