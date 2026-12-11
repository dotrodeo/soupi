import { describe, expect, it } from 'vitest';

import { runProcess } from '../../../utils/run-process';

const node = process.execPath;

describe('runProcess()', () => {
    it('collects stdout, stderr and the exit code', async () => {
        const result = await runProcess(
            node,
            ['-e', 'process.stdout.write("out"); process.stderr.write("err"); process.exit(3)'],
            { timeout: 10_000 },
        );
        expect(result).toEqual({ error: undefined, status: 3, stderr: 'err', stdout: 'out' });
    });

    it('passes arguments through untouched', async () => {
        const json = JSON.stringify(['2 cups "flour"', "1 tsp salt's"]);
        const result = await runProcess(
            node,
            ['-e', 'process.stdout.write(process.argv[1])', json],
            {
                timeout: 10_000,
            },
        );
        expect(result.stdout).toBe(json);
    });

    it('returns an error, not a rejection, when the command does not exist', async () => {
        const result = await runProcess('/nonexistent/python', [], { timeout: 10_000 });
        expect(result.error?.message).toMatch(/ENOENT/);
        expect(result.status).toBeNull();
    });

    it('kills a process that runs past the timeout', async () => {
        const started = Date.now();
        const result = await runProcess(node, ['-e', 'setTimeout(() => {}, 60_000)'], {
            timeout: 200,
        });
        expect(result.error?.message).toMatch(/timed out/);
        expect(result.status).toBeNull();
        expect(Date.now() - started).toBeLessThan(5_000);
    });

    it('does not block the event loop while the process runs', async () => {
        let ticks = 0;
        const interval = setInterval(() => ticks++, 10);
        await runProcess(node, ['-e', 'setTimeout(() => {}, 300)'], { timeout: 10_000 });
        clearInterval(interval);
        expect(ticks).toBeGreaterThan(5);
    });
});
