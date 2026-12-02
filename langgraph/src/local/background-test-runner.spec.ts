import { describe, expect, it } from 'vitest';
import { BackgroundTestRunner } from './background-test-runner.js';
import type { LocalLlmClient } from './local-llm.js';

describe('BackgroundTestRunner', () => {
  it('runs tests in the background and skips repeating when fingerprints match', async () => {
    let runs = 0;
    const runner = new BackgroundTestRunner({
      workspaceRoot: '/tmp/ws',
      fingerprintOf: async (files) => Object.fromEntries(files.map((f) => [f, 'hash-1'])),
      run: async () => {
        runs += 1;
        return { succeeded: true, outputTail: 'OK' };
      },
    });

    const first = await runner.enqueue({
      project: 'ibid-website',
      command: 'npx nx test ibid-website',
      files: ['apps/ibid-website/src/a.spec.ts'],
    });
    expect(first.action).toBe('queued');
    await runner.waitForAll();

    const completed = runner.drainCompleted();
    expect(completed).toHaveLength(1);
    expect(completed[0]?.status).toBe('passed');
    expect(runner.drainCompleted()).toHaveLength(0);

    const second = await runner.enqueue({
      project: 'ibid-website',
      command: 'npx nx test ibid-website',
      files: ['apps/ibid-website/src/a.spec.ts'],
    });
    expect(second.action).toBe('skipped-cached');
    expect(runs).toBe(1);
  });

  it('compresses failures using localLlm and delivers them once via drainCompleted', async () => {
    const localLlm: LocalLlmClient = {
      invokeStructured: async () =>
        ({
          ok: true,
          data: { rootCause: 'Assertion failed', files: [{ path: 'a.spec.ts', error: 'expected 2 got 1' }] },
        }) as never,
    };
    const runner = new BackgroundTestRunner({
      workspaceRoot: '/tmp/ws',
      localLlm,
      fingerprintOf: async () => ({ 'a.spec.ts': 'h1' }),
      run: async () => ({ succeeded: false, outputTail: 'x'.repeat(2000) }),
    });

    await runner.enqueue({
      project: 'ibid-website',
      command: 'npx nx test ibid-website',
      files: ['a.spec.ts'],
    });
    await runner.waitForAll();

    const completed = runner.drainCompleted();
    expect(completed).toHaveLength(1);
    expect(completed[0]?.status).toBe('failed');
    expect(completed[0]?.summary).toBe('Assertion failed\n- a.spec.ts: expected 2 got 1');
  });

  it('queues an incremental narrowed job without aborting when new files do not collide', async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const commands: string[] = [];

    const runner = new BackgroundTestRunner({
      workspaceRoot: '/tmp/ws',
      fingerprintOf: async (files) => Object.fromEntries(files.map((f) => [f, 'same'])),
      run: async (command) => {
        commands.push(command);
        if (commands.length === 1) {
          await firstGate;
        }
        return { succeeded: true, outputTail: 'OK' };
      },
    });

    const first = await runner.enqueue({
      project: 'ibid-website',
      command: 'npx nx test ibid-website',
      files: ['apps/ibid-website/src/a.spec.ts'],
    });
    const second = await runner.enqueue({
      project: 'ibid-website',
      command: 'npx nx test ibid-website',
      files: ['apps/ibid-website/src/b.spec.ts'],
    });

    expect(second.action).toBe('queued-incremental');
    expect(second.abortedJobId).toBeUndefined();
    expect(second.job.effectiveCommand).toBe('npx nx test ibid-website --include=apps/ibid-website/src/b.spec.ts');
    expect(runner.status({ jobId: first.job.jobId })[0]?.status).toBe('running');

    releaseFirst();
    await runner.waitForAll();
    expect(runner.status({ jobId: first.job.jobId })[0]?.status).toBe('passed');
    expect(runner.status({ jobId: second.job.jobId })[0]?.status).toBe('passed');
  });

  it('aborts the running job and restarts only the colliding spec on collision', async () => {
    let hashA = 'v1';
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let firstAborted = false;

    const runner = new BackgroundTestRunner({
      workspaceRoot: '/tmp/ws',
      fingerprintOf: async (files) =>
        Object.fromEntries(files.map((f) => [f, f.endsWith('a.spec.ts') ? hashA : 'v1'])),
      run: async (command, _cwd, signal) => {
        if (command === 'npx nx test ibid-website') {
          signal?.addEventListener('abort', () => {
            firstAborted = true;
            releaseFirst();
          });
          await firstGate;
          return { succeeded: false, outputTail: 'aborted' };
        }
        return { succeeded: true, outputTail: 'OK' };
      },
    });

    const first = await runner.enqueue({
      project: 'ibid-website',
      command: 'npx nx test ibid-website',
      files: ['apps/ibid-website/src/a.spec.ts', 'apps/ibid-website/src/b.spec.ts'],
    });

    hashA = 'v2';
    const second = await runner.enqueue({
      project: 'ibid-website',
      command: 'npx nx test ibid-website',
      files: ['apps/ibid-website/src/a.spec.ts', 'apps/ibid-website/src/b.spec.ts'],
    });

    expect(second.action).toBe('restarted-on-collision');
    expect(second.abortedJobId).toBe(first.job.jobId);
    expect(second.job.effectiveCommand).toBe('npx nx test ibid-website --include=apps/ibid-website/src/a.spec.ts');

    await runner.waitForAll();
    expect(firstAborted).toBe(true);
    expect(runner.status({ jobId: first.job.jobId })[0]?.status).toBe('aborted');
    expect(runner.status({ jobId: second.job.jobId })[0]?.status).toBe('passed');
  });

  it('runs inside an isolated worktree and cleans it up afterwards', async () => {
    let cleaned = false;
    let usedCwd = '';
    const runner = new BackgroundTestRunner({
      workspaceRoot: '/tmp/ws',
      fingerprintOf: async () => ({ 'a.spec.ts': 'h1' }),
      createWorktree: async () => ({
        path: '/tmp/wt-123',
        cleanup: async () => {
          cleaned = true;
        },
      }),
      run: async (_command, cwd) => {
        usedCwd = cwd;
        return { succeeded: true, outputTail: 'OK' };
      },
    });

    await runner.enqueue({
      project: 'ibid-website',
      command: 'npx nx test ibid-website',
      files: ['a.spec.ts'],
      useWorktree: true,
    });
    await runner.waitForAll();

    expect(usedCwd).toBe('/tmp/wt-123');
    expect(cleaned).toBe(true);
  });
});
