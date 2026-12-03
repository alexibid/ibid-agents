import { mkdtemp, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HealthWatchdog, parseHealthEndpoints } from './health-watchdog.js';
import type { LocalLlmClient } from './local-llm.js';

describe('HealthWatchdog', () => {
  it('reports all services healthy when database, local llm, engine, and endpoints pass', async () => {
    const watchdog = new HealthWatchdog({
      workspaceRoot: '/tmp/ws',
      checkDatabase: async () => undefined,
      checkEngine: async () => ({ runningCount: 2, needsRestart: false }),
      endpoints: [{ name: 'api', url: 'http://127.0.0.1:3000/health' }],
      fetchImpl: async () => new Response('{}', { status: 200 }),
    });

    const report = await watchdog.runOnce();
    expect(report.healthy).toBe(true);
    expect(report.services.map((s) => [s.name, s.ok])).toEqual([
      ['database', true],
      ['local-llm', true],
      ['ibid-langgraph', true],
      ['api', true],
    ]);
    expect(watchdog.latest()).toEqual(report);
  });

  it('reports the mlx server unhealthy when it lists models but its generation thread is dead', async () => {
    const watchdog = new HealthWatchdog({
      workspaceRoot: '/tmp/ws',
      localLlmBackend: 'mlx',
      localLlmUrl: 'http://127.0.0.1:11435',
      checkDatabase: async () => undefined,
      checkEngine: async () => ({ runningCount: 1, needsRestart: false }),
      fetchImpl: async (input) =>
        String(input).endsWith('/health')
          ? new Response('{"status": "unavailable"}', { status: 503 })
          : new Response('{"data": []}', { status: 200 }),
    });

    const report = await watchdog.runOnce();
    const localLlm = report.services.find((service) => service.name === 'local-llm');
    expect(localLlm).toMatchObject({ ok: false, detail: 'HTTP 503' });
    expect(report.healthy).toBe(false);
  });

  it('uses localLlm to summarize failing services when local-llm is healthy', async () => {
    const localLlm: LocalLlmClient = {
      invokeStructured: async () => ({ ok: true, data: { summary: 'PostgreSQL is unreachable.' } }) as never,
    };
    const watchdog = new HealthWatchdog({
      workspaceRoot: '/tmp/ws',
      checkDatabase: async () => {
        throw new Error('ECONNREFUSED');
      },
      checkEngine: async () => ({ runningCount: 1, needsRestart: false }),
      localLlm,
      fetchImpl: async () => new Response('{}', { status: 200 }),
    });

    const report = await watchdog.runOnce();
    expect(report.healthy).toBe(false);
    expect(report.summary).toBe('PostgreSQL is unreachable.');
  });

  it('cleans stale background worktrees and prunes git worktrees', async () => {
    const sandbox = await mkdtemp(join(tmpdir(), 'watchdog-test-'));
    const stale = join(sandbox, 'ibid-bg-test-old');
    await mkdtemp(join(sandbox, 'keep-other-'));
    const { mkdir } = await import('node:fs/promises');
    await mkdir(stale, { recursive: true });
    const oldTime = new Date(Date.now() - 120_000);
    await utimes(stale, oldTime, oldTime);

    let pruned = false;
    const watchdog = new HealthWatchdog({
      workspaceRoot: '/tmp/ws',
      tempDir: sandbox,
      staleWorktreeAgeMs: 60_000,
      checkDatabase: async () => undefined,
      checkEngine: async () => ({ runningCount: 1, needsRestart: false }),
      fetchImpl: async () => new Response('{}', { status: 200 }),
      pruneWorktrees: async () => {
        pruned = true;
      },
    });

    const report = await watchdog.runOnce();
    expect(report.cleanedWorktrees).toEqual([stale]);
    expect(pruned).toBe(true);
    await rm(sandbox, { recursive: true, force: true });
  });

  it('parses MONITOR_HEALTH_URLS into named endpoint checks', () => {
    expect(parseHealthEndpoints('app=http://127.0.0.1:4200, http://127.0.0.1:3000/health')).toEqual([
      { name: 'app', url: 'http://127.0.0.1:4200' },
      { name: 'http://127.0.0.1:3000/health', url: 'http://127.0.0.1:3000/health' },
    ]);
  });
});
