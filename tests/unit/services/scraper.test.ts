import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const pages = new Map<string, string>();
const failingPages = new Set<string>();
const generateObject = vi.fn();
const setUserAgent = vi.fn();
const setExtraHTTPHeaders = vi.fn();
const setRequestInterception = vi.fn();
let onRequest: ((request: unknown) => Promise<void>) | undefined;

vi.mock('puppeteer', () => ({
    default: {
        launch: vi.fn(async () => ({
            close: vi.fn(),
            newPage: vi.fn(async () => {
                let url = '';
                return {
                    content: vi.fn(async () => pages.get(url) ?? '<html></html>'),
                    goto: vi.fn(async (u: string) => {
                        if (failingPages.has(u)) throw new Error('Navigation timeout');
                        url = u;
                    }),
                    on: vi.fn((event: string, handler: typeof onRequest) => {
                        if (event === 'request') onRequest = handler;
                    }),
                    setExtraHTTPHeaders,
                    setRequestInterception,
                    setUserAgent,
                };
            }),
            userAgent: vi.fn(
                async () =>
                    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36',
            ),
        })),
    },
}));
vi.mock('ai', () => ({ generateObject: (...args: unknown[]) => generateObject(...args) }));
vi.mock('@ai-sdk/openai', () => ({ openai: vi.fn(() => 'model') }));
vi.mock('../../../utils/logger', () => ({
    default: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));
// No real DNS in unit tests: every name is public except the ones listed here.
const privateHosts: Record<string, string> = {
    'db.internal': '172.18.0.2',
    localhost: '127.0.0.1',
};
vi.mock('node:dns', () => ({
    promises: {
        lookup: vi.fn(async (host: string) => [
            { address: privateHosts[host] ?? '93.184.215.14', family: 4 },
        ]),
    },
}));

const { scrapeRecipe } = await import('../../../src/services/scraper');

const recipePage = `<html><head><script type="application/ld+json">${JSON.stringify({
    '@type': 'Recipe',
    name: 'Toast',
    prepTime: 'PT5M',
    recipeIngredient: ['2 slices bread', 'butter'],
    recipeInstructions: [{ '@type': 'HowToStep', text: 'Toast the bread.' }],
})}</script></head><body></body></html>`;
const chattyPage =
    '<html><head><meta property="og:description" content="Made soup again, so cozy!"></head><body></body></html>';

describe('scrapeRecipe()', () => {
    const savedKey = process.env.OPENAI_API_KEY;
    beforeEach(() => {
        pages.clear();
        failingPages.clear();
        generateObject.mockReset();
    });
    afterEach(() => {
        if (savedKey === undefined) delete process.env.OPENAI_API_KEY;
        else process.env.OPENAI_API_KEY = savedKey;
    });

    it('reads structured data without the AI', async () => {
        process.env.OPENAI_API_KEY = 'test';
        pages.set('https://example.com/toast', recipePage);

        const recipe = await scrapeRecipe('https://example.com/toast');

        expect(recipe).toEqual({
            cookTime: null,
            ingredients: ['2 slices bread', 'butter'],
            instructions: ['Toast the bread.'],
            name: 'Toast',
            notes: null,
            optionalIngredients: [],
            prepTime: '5 mins',
            servings: null,
            source: 'https://example.com/toast',
        });
        expect(generateObject).not.toHaveBeenCalled();
    });

    it('presents itself as a regular Chrome, not HeadlessChrome', async () => {
        pages.set('https://example.com/toast', recipePage);

        await scrapeRecipe('https://example.com/toast');

        expect(setUserAgent).toHaveBeenCalledWith(
            'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        );
        expect(setExtraHTTPHeaders).toHaveBeenCalledWith({ 'Accept-Language': 'en-US,en;q=0.9' });
    });

    it('returns null without an AI key when the rules find nothing', async () => {
        delete process.env.OPENAI_API_KEY;
        pages.set('https://www.instagram.com/p/1', chattyPage);

        expect(await scrapeRecipe('https://www.instagram.com/p/1', { allowAi: true })).toBeNull();
        expect(generateObject).not.toHaveBeenCalled();
    });

    it('never asks the AI for a user without AI access, even with a key', async () => {
        process.env.OPENAI_API_KEY = 'test';
        pages.set('https://www.instagram.com/p/1', chattyPage);

        expect(await scrapeRecipe('https://www.instagram.com/p/1')).toBeNull();
        expect(await scrapeRecipe('https://www.instagram.com/p/1', { allowAi: false })).toBeNull();
        expect(generateObject).not.toHaveBeenCalled();
    });

    it('asks the AI about a caption the rules can not read, when a key is set', async () => {
        process.env.OPENAI_API_KEY = 'test';
        pages.set('https://www.instagram.com/p/1', chattyPage);
        generateObject.mockResolvedValue({
            object: { ingredients: ['carrots', 'stock'], instructions: ['Simmer.'], name: 'Soup' },
        });

        const recipe = await scrapeRecipe('https://www.instagram.com/p/1', { allowAi: true });

        expect(generateObject).toHaveBeenCalledTimes(1);
        expect(generateObject.mock.calls[0][0].prompt).toContain('Made soup again, so cozy!');
        expect(recipe).toMatchObject({
            ingredients: ['carrots', 'stock'],
            instructions: ['Simmer.'],
            name: 'Soup',
            source: 'https://www.instagram.com/p/1',
        });
    });

    it('follows a recipe link the AI finds, once', async () => {
        process.env.OPENAI_API_KEY = 'test';
        pages.set('https://www.tiktok.com/@cook/video/1', chattyPage);
        pages.set('https://example.com/toast', recipePage);
        generateObject.mockResolvedValue({
            object: {
                externalLink: 'https://example.com/toast',
                ingredients: [],
                instructions: [],
            },
        });

        const recipe = await scrapeRecipe('https://www.tiktok.com/@cook/video/1', {
            allowAi: true,
        });

        expect(recipe?.name).toBe('Toast');
        expect(recipe?.source).toBe('https://example.com/toast');
        expect(generateObject).toHaveBeenCalledTimes(1);
    });

    it('returns no recipe, not an error, when the AI call fails', async () => {
        process.env.OPENAI_API_KEY = 'test';
        pages.set('https://www.instagram.com/p/1', chattyPage);
        generateObject.mockRejectedValue(new Error('429 Too Many Requests'));

        await expect(
            scrapeRecipe('https://www.instagram.com/p/1', { allowAi: true }),
        ).resolves.toBeNull();
    });

    it('gives the AI call a timeout and spells out its retries', async () => {
        process.env.OPENAI_API_KEY = 'test';
        pages.set('https://www.instagram.com/p/1', chattyPage);
        generateObject.mockResolvedValue({ object: { ingredients: [], instructions: [] } });

        await scrapeRecipe('https://www.instagram.com/p/1', { allowAi: true });

        const args = generateObject.mock.calls[0][0];
        expect(args.abortSignal).toBeInstanceOf(AbortSignal);
        expect(args.maxRetries).toBe(2);
    });

    it('returns no recipe when the link the AI found will not load', async () => {
        process.env.OPENAI_API_KEY = 'test';
        pages.set('https://www.tiktok.com/@cook/video/1', chattyPage);
        failingPages.add('https://example.com/broken');
        generateObject.mockResolvedValue({
            object: {
                externalLink: 'https://example.com/broken',
                ingredients: [],
                instructions: [],
            },
        });

        await expect(
            scrapeRecipe('https://www.tiktok.com/@cook/video/1', { allowAi: true }),
        ).resolves.toBeNull();
    });

    it('never loads a local or non-web URL', async () => {
        const puppeteer = (await import('puppeteer')).default;
        vi.mocked(puppeteer.launch).mockClear();
        for (const url of [
            'http://localhost:3000/',
            'http://127.0.0.1/',
            'http://192.168.1.20/recipes',
            'http://db.internal:5432/',
            'http://[::1]/',
            'file:///etc/passwd',
            'not a url',
        ]) {
            await expect(scrapeRecipe(url)).resolves.toBeNull();
        }
        expect(puppeteer.launch).not.toHaveBeenCalled();
    });

    it("blocks the page's own requests to local addresses", async () => {
        pages.set('https://example.com/toast', recipePage);
        await scrapeRecipe('https://example.com/toast');
        expect(setRequestInterception).toHaveBeenCalledWith(true);

        const request = (url: string) => ({
            abort: vi.fn(async () => {}),
            continue: vi.fn(async () => {}),
            isInterceptResolutionHandled: () => false,
            url: () => url,
        });
        const redirect = request('http://192.168.1.20/admin');
        const image = request('https://cdn.example.com/toast.jpg');
        const inline = request('data:image/png;base64,AAAA');
        for (const r of [redirect, image, inline]) await onRequest!(r);

        expect(redirect.abort).toHaveBeenCalled();
        expect(redirect.continue).not.toHaveBeenCalled();
        expect(image.continue).toHaveBeenCalled();
        expect(inline.continue).toHaveBeenCalled();
    });
});
