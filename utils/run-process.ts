import { spawn } from 'node:child_process';

export interface ProcessResult {
    /** Set when the process couldn't start, or was killed for running too long. */
    error?: Error;
    /** The exit code, or null when it was killed. */
    status: null | number;
    stderr: string;
    stdout: string;
}

/**
 * Runs a command and collects its output without blocking the event loop (unlike
 * spawnSync, which holds every other request until the process exits). Never
 * rejects: a failure to start or a timeout comes back as `error`.
 */
export function runProcess(
    command: string,
    args: string[],
    { timeout }: { timeout: number },
): Promise<ProcessResult> {
    return new Promise((resolve) => {
        let stdout = '';
        let stderr = '';
        let error: Error | undefined;
        const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
        child.stdout.setEncoding('utf-8').on('data', (chunk: string) => (stdout += chunk));
        child.stderr.setEncoding('utf-8').on('data', (chunk: string) => (stderr += chunk));

        const timer = setTimeout(() => {
            error = new Error(`timed out after ${timeout} ms`);
            child.kill('SIGKILL');
        }, timeout);

        // 'error' without 'close' when the command can't start (ENOENT).
        child.on('error', (err) => {
            clearTimeout(timer);
            resolve({ error: error ?? err, status: null, stderr, stdout });
        });
        child.on('close', (status) => {
            clearTimeout(timer);
            resolve({ error, status, stderr, stdout });
        });
    });
}
