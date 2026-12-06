import type { Request, Response } from 'express';

import { vi } from 'vitest';

import { prismaMock } from '../../mocks/prisma';

vi.mock('@clerk/express', () => ({ getAuth: vi.fn() }));
vi.mock('../../../prisma', () => ({ default: prismaMock }));

import { getAuth } from '@clerk/express';

import requireAiAccess, { hasAiAccess } from '../../../src/middleware/require-ai-access';

const getAuthMock = vi.mocked(getAuth);

function mockReqRes() {
    const req = {} as Request;
    const resMock = {
        json: vi.fn().mockReturnThis(),
        status: vi.fn().mockReturnThis(),
    };
    const res = resMock as Response & typeof resMock;
    const next = vi.fn();
    return { next, req, res };
}

describe('requireAiAccess()', () => {
    it('calls next() for a user with AI access', async () => {
        getAuthMock.mockReturnValue({ userId: 'user_1' } as never);
        prismaMock.user.findUnique.mockResolvedValue({ aiEnabled: true } as never);
        const { next, req, res } = mockReqRes();

        await requireAiAccess()(req, res, next);

        expect(next).toHaveBeenCalledOnce();
        expect(prismaMock.user.findUnique).toHaveBeenCalledWith({
            select: { aiEnabled: true },
            where: { id: 'user_1' },
        });
    });

    it('returns 403 for a user without AI access', async () => {
        getAuthMock.mockReturnValue({ userId: 'user_1' } as never);
        prismaMock.user.findUnique.mockResolvedValue({ aiEnabled: false } as never);
        const { next, req, res } = mockReqRes();

        await requireAiAccess()(req, res, next);

        expect(next).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(403);
    });

    it('returns 403 for an unknown user', async () => {
        getAuthMock.mockReturnValue({ userId: 'user_1' } as never);
        prismaMock.user.findUnique.mockResolvedValue(null);
        const { next, req, res } = mockReqRes();

        await requireAiAccess()(req, res, next);

        expect(next).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(403);
    });
});

describe('hasAiAccess()', () => {
    it('is false without a user, without asking the database', async () => {
        expect(await hasAiAccess(null)).toBe(false);
        expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
    });
});
