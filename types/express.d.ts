import { Household } from '@prisma/client';

declare global {
    namespace Express {
        interface Request {
            /** Set by authenticate() for a request with a valid demo token. */
            demoUserId?: string;
            household: Household;
            userId: string;
        }
    }
}
