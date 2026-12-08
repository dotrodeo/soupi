import { describe, expect, it } from 'vitest';

import { isDemoUserId, signDemoToken, verifyDemoToken } from '../../../utils/demo-token';

const secret = 'unit-test-demo-secret-0123456789abcdef';
const later = new Date(Date.now() + 60_000);

describe('demo tokens', () => {
    it('round-trips a demo user id', () => {
        const token = signDemoToken('demo_abc', later, secret);
        expect(verifyDemoToken(token, secret)).toBe('demo_abc');
    });

    it('refuses an expired token', () => {
        const token = signDemoToken('demo_abc', later, secret);
        expect(verifyDemoToken(token, secret, later.getTime() + 1000)).toBeNull();
    });

    it('refuses a token signed with another secret', () => {
        const token = signDemoToken('demo_abc', later, `${secret}x`);
        expect(verifyDemoToken(token, secret)).toBeNull();
    });

    it('refuses a token that names a non-demo user', () => {
        const token = signDemoToken('user_real', later, secret);
        expect(verifyDemoToken(token, secret)).toBeNull();
    });

    it('refuses malformed tokens', () => {
        for (const bad of ['', 'demo.', 'demo.a', 'demo.a.b.c', 'eyJhbGciOi.x.y']) {
            expect(verifyDemoToken(bad, secret)).toBeNull();
        }
    });

    it('tells demo user ids apart', () => {
        expect(isDemoUserId('demo_abc')).toBe(true);
        expect(isDemoUserId('user_abc')).toBe(false);
        expect(isDemoUserId(null)).toBe(false);
    });
});
