import { vi } from 'vitest';

import { prismaMock } from '../../mocks/prisma';
import '../../mocks/broadcast';

vi.mock('../../../prisma', () => ({ default: prismaMock }));
vi.mock('../../../utils/sse');

const { joinHousehold } = await import('../../../src/services/household');

const mockHousehold = {
    createdAt: new Date('2024-01-01'),
    deletedAt: null,
    demoExpiresAt: null,
    id: 1,
    joinToken: 'token-abc',
    name: 'My Household',
    updatedAt: new Date('2024-01-01'),
};

describe('joinHousehold()', () => {
    it('normalizes the join token then finds the household by it and runs transaction', async () => {
        prismaMock.household.findFirstOrThrow.mockResolvedValue(mockHousehold);
        prismaMock.$transaction.mockResolvedValue([null, mockHousehold] as never);

        // Pass a lowercase/whitespace token; it should be trimmed + uppercased.
        const result = await joinHousehold('user_1', '  fern-2931 ');

        expect(prismaMock.household.findFirstOrThrow).toHaveBeenCalledWith({
            where: { deletedAt: null, demoExpiresAt: null, joinToken: 'FERN-2931' },
        });
        expect(prismaMock.$transaction).toHaveBeenCalledOnce();
        expect(result).toEqual(mockHousehold);
    });

    it('throws when household is not found', async () => {
        prismaMock.household.findFirstOrThrow.mockRejectedValue(new Error('Not found'));

        await expect(joinHousehold('user_1', 'bad-token')).rejects.toThrow('Not found');
    });
});
