import { createHmac, timingSafeEqual } from 'node:crypto';

// Demo sessions (sous-web's "try the demo") don't go through Clerk: soupi signs a
// short-lived token naming a throwaway demo user. The format is
// `demo.<base64url payload>.<base64url HMAC-SHA256>`, signed with DEMO_TOKEN_SECRET.

export const DEMO_TOKEN_PREFIX = 'demo.';
export const DEMO_USER_PREFIX = 'demo_';

interface DemoClaims {
    /** Expiry, in seconds since the epoch. */
    exp: number;
    /** The demo user's id. */
    sub: string;
}

const sign = (payload: string, secret: string) =>
    createHmac('sha256', secret).update(payload).digest('base64url');

export function demoSecret(): string | undefined {
    const secret = process.env.DEMO_TOKEN_SECRET;
    return secret && secret.length >= 32 ? secret : undefined;
}

export function isDemoUserId(userId: null | string | undefined): boolean {
    return typeof userId === 'string' && userId.startsWith(DEMO_USER_PREFIX);
}

export function signDemoToken(userId: string, expiresAt: Date, secret: string): string {
    const claims: DemoClaims = { exp: Math.floor(expiresAt.getTime() / 1000), sub: userId };
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
    return `${DEMO_TOKEN_PREFIX}${payload}.${sign(payload, secret)}`;
}

/** The demo user id a token names, or null if it's malformed, forged or expired. */
export function verifyDemoToken(token: string, secret: string, now = Date.now()): null | string {
    if (!token.startsWith(DEMO_TOKEN_PREFIX)) return null;
    const [payload, signature, ...rest] = token.slice(DEMO_TOKEN_PREFIX.length).split('.');
    if (!payload || !signature || rest.length > 0) return null;

    const expected = Buffer.from(sign(payload, secret));
    const actual = Buffer.from(signature);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;

    let claims: Partial<DemoClaims>;
    try {
        claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    } catch {
        return null;
    }
    if (typeof claims.sub !== 'string' || !isDemoUserId(claims.sub)) return null;
    if (typeof claims.exp !== 'number' || claims.exp * 1000 <= now) return null;
    return claims.sub;
}
