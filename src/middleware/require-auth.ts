import { NextFunction, Request, Response } from 'express';

import { currentUserId } from './auth';

export default function requireAuth() {
    return function (req: Request, res: Response, next: NextFunction) {
        const userId = currentUserId(req);

        if (!userId) {
            return res.status(401).json({ error: 'Unauthorized' });
        }
        next();
    };
}
