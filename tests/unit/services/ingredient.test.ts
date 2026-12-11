import { beforeEach, describe, expect, it, vi } from 'vitest';

import { mockIngredient, mockRecipe } from '../../fixtures/recipe';
import { prismaMock } from '../../mocks/prisma';

vi.mock('../../../prisma/index', () => ({ default: prismaMock }));
const loggerMock = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn(), warn: vi.fn() }));
vi.mock('../../../utils/logger', () => ({ default: loggerMock }));

// The parser process is mocked; set what it returns per test.
const runProcessMock = vi.fn();
vi.mock('../../../utils/run-process', () => ({
    runProcess: async (...args: unknown[]) => runProcessMock(...args),
}));

const { parseIngredients } = await import('../../../src/services/ingredient');

// Set required env vars
beforeEach(() => {
    runProcessMock.mockClear();
    process.env.NLP_PYTHON_PATH = '/usr/bin/python3';
    process.env.NLP_PARSER_PATH = '/app/python/parser.py';
});

const validParsedOutput = JSON.stringify([
    {
        amount: [{ quantity: '2', unit: 'cups' }],
        name: [{ text: 'flour' }],
        preparation: null,
        sentence: '2 cups flour',
        size: null,
    },
]);

describe('parseIngredients() — error paths', () => {
    it('throws when NLP_PARSER_PATH is not set', async () => {
        delete process.env.NLP_PARSER_PATH;

        await expect(parseIngredients(mockRecipe)).rejects.toThrow(
            'NLP_PYTHON_PATH and NLP_PARSER_PATH are required',
        );
        expect(runProcessMock).not.toHaveBeenCalled();
    });

    it('throws when the parser process cannot start or times out', async () => {
        runProcessMock.mockReturnValue({
            error: new Error('spawn ENOENT'),
            status: null,
            stderr: '',
            stdout: '',
        });

        await expect(parseIngredients(mockRecipe)).rejects.toThrow(
            'NLP parser process error: spawn ENOENT',
        );
    });

    it('throws when exit code is non-zero', async () => {
        runProcessMock.mockReturnValue({
            error: null,
            status: 1,
            stderr: 'SyntaxError: bad code',
            stdout: '',
        });

        await expect(parseIngredients(mockRecipe)).rejects.toThrow('NLP parser exited with code 1');
    });

    it('includes stderr in non-zero exit error message', async () => {
        runProcessMock.mockReturnValue({
            error: null,
            status: 2,
            stderr: 'ImportError: no module',
            stdout: '',
        });

        await expect(parseIngredients(mockRecipe)).rejects.toThrow('ImportError: no module');
    });

    it('throws when stdout is empty', async () => {
        runProcessMock.mockReturnValue({ error: null, status: 0, stderr: '', stdout: '' });

        await expect(parseIngredients(mockRecipe)).rejects.toThrow('NLP parser produced no output');
    });

    it('throws when stdout is invalid JSON', async () => {
        runProcessMock.mockReturnValue({
            error: null,
            status: 0,
            stderr: '',
            stdout: 'not json {{{',
        });

        await expect(parseIngredients(mockRecipe)).rejects.toThrow(
            'NLP parser returned invalid JSON',
        );
    });

    it('throws when stdout is valid JSON but not an array', async () => {
        runProcessMock.mockReturnValue({
            error: null,
            status: 0,
            stderr: '',
            stdout: '{"result": true}',
        });

        await expect(parseIngredients(mockRecipe)).rejects.toThrow(
            'NLP parser returned unexpected output format',
        );
    });
});

describe('parseIngredients() — retry logic', () => {
    it('retries once when stdout starts with "Downloading"', async () => {
        runProcessMock
            .mockReturnValueOnce({
                error: null,
                status: 0,
                stderr: '',
                stdout: 'Downloading model...',
            })
            .mockReturnValueOnce({ error: null, status: 0, stderr: '', stdout: validParsedOutput });

        prismaMock.$transaction.mockResolvedValue([]);
        prismaMock.recipe.findUniqueOrThrow.mockResolvedValue(mockRecipe as any);

        await parseIngredients(mockRecipe);

        expect(runProcessMock).toHaveBeenCalledTimes(2);
    });

    it('throws on second "Downloading" without infinite loop', async () => {
        runProcessMock.mockReturnValue({
            error: null,
            status: 0,
            stderr: '',
            stdout: 'Downloading model...',
        });

        await expect(parseIngredients(mockRecipe)).rejects.toThrow(
            'NLP model is still downloading, please try again later',
        );
        expect(runProcessMock).toHaveBeenCalledTimes(2);
    });
});

describe('parseIngredients() — success path', () => {
    it('parses output and updates all ingredients in a transaction', async () => {
        runProcessMock.mockReturnValue({
            error: null,
            status: 0,
            stderr: '',
            stdout: validParsedOutput,
        });
        prismaMock.ingredient.update.mockResolvedValue(mockIngredient);
        prismaMock.$transaction.mockResolvedValue([mockIngredient]);
        prismaMock.recipe.findUniqueOrThrow.mockResolvedValue(mockRecipe as any);

        const result = await parseIngredients(mockRecipe);

        expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
        expect(prismaMock.recipe.findUniqueOrThrow).toHaveBeenCalledWith(
            expect.objectContaining({ where: { id: mockRecipe.id } }),
        );
        expect(result).toEqual(mockRecipe);
    });

    it('fetches recipe from DB when called with a numeric id', async () => {
        prismaMock.recipe.findUniqueOrThrow
            .mockResolvedValueOnce(mockRecipe as any) // initial fetch by id
            .mockResolvedValueOnce(mockRecipe as any); // final fetch after updates
        runProcessMock.mockReturnValue({
            error: null,
            status: 0,
            stderr: '',
            stdout: validParsedOutput,
        });
        prismaMock.$transaction.mockResolvedValue([]);

        await parseIngredients(1);

        // First call: fetch recipe by id
        expect(prismaMock.recipe.findUniqueOrThrow).toHaveBeenCalledWith(
            expect.objectContaining({ where: { id: 1 } }),
        );
    });
});

describe('parseIngredients() — lines the parser cannot fully read', () => {
    const sauceHeading = { ...mockIngredient, id: 2, item: null, sentence: 'For the sauce:' };
    const badLine = { ...mockIngredient, id: 3, item: null, sentence: '???' };
    const recipe = { ...mockRecipe, ingredients: [mockIngredient, sauceHeading, badLine] };

    beforeEach(() => {
        loggerMock.warn.mockClear();
        prismaMock.ingredient.update.mockClear();
        prismaMock.$transaction.mockResolvedValue([]);
        prismaMock.recipe.findUniqueOrThrow.mockResolvedValue(recipe as any);
        runProcessMock.mockReturnValue({
            error: null,
            status: 0,
            stderr: '',
            stdout: JSON.stringify([
                ...JSON.parse(validParsedOutput),
                // A heading has no item: the parser returns an empty name list.
                { amount: [], name: [], preparation: null, sentence: 'For the sauce:', size: null },
                // A line the parser failed on comes back with its error.
                { error: 'bad line', sentence: '???' },
            ]),
        });
    });

    it('still updates every line when one has no name or failed to parse', async () => {
        await parseIngredients(recipe);

        const updates = prismaMock.ingredient.update.mock.calls.map(([args]) => args);
        expect(updates).toHaveLength(3);
        expect(updates[0]).toMatchObject({ data: { amount: '2', item: 'flour', unit: 'cups' } });
        expect(updates[1]).toMatchObject({
            data: { amount: null, item: undefined },
            where: { id: 2 },
        });
        expect(updates[2]).toMatchObject({
            data: { amount: null, item: undefined },
            where: { id: 3 },
        });
    });

    it('logs the lines that failed to parse', async () => {
        await parseIngredients(recipe);

        expect(loggerMock.warn).toHaveBeenCalledWith(
            expect.objectContaining({ failed: [{ error: 'bad line', sentence: '???' }] }),
            expect.any(String),
        );
    });
});

describe('parseIngredients() — no ingredients', () => {
    it('returns the recipe without starting the parser', async () => {
        const empty = { ...mockRecipe, ingredients: [] };

        const result = await parseIngredients(empty);

        expect(runProcessMock).not.toHaveBeenCalled();
        expect(result).toBe(empty);
    });
});
