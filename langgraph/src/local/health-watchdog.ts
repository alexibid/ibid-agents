import { readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { readCommand } from '../checks/shell.js';
import type { LocalLlmClient } from './local-llm.js';

export interface EndpointCheck {
  readonly name: string;
  readonly url: string;
}

export interface ServiceHealth {
  readonly name: string;
  readonly ok: boolean;
  readonly latencyMs?: number;
  readonly detail?: string;
}

export interface HealthReport {
  readonly checkedAt: string;
  readonly healthy: boolean;
  readonly services: readonly ServiceHealth[];
  readonly cleanedWorktrees: readonly string[];
  readonly summary: string;
}

export interface HealthWatchdogOptions {
  readonly workspaceRoot: string;
  readonly checkDatabase: () => Promise<void>;
  readonly checkEngine: () => Promise<{ readonly runningCount: number; readonly needsRestart: boolean }>;
  readonly localLlmUrl?: string;
  readonly localLlmBackend?: 'mlx' | 'ollama';
  readonly endpoints?: readonly EndpointCheck[];
  readonly localLlm?: LocalLlmClient;
  readonly fetchImpl?: typeof fetch;
  readonly staleWorktreeAgeMs?: number;
  readonly tempDir?: string;
  readonly pruneWorktrees?: () => Promise<void>;
}

const HEALTH_TIMEOUT_MS = 3000;
const DEFAULT_STALE_WORKTREE_MS = 1_800_000;
const WORKTREE_PREFIX = 'ibid-bg-test-';

const IncidentSummarySchema = z.object({
  summary: z.string().min(1),
});

export class HealthWatchdog {
  private readonly options: HealthWatchdogOptions;
  private readonly fetchFn: typeof fetch;
  private readonly tempDir: string;
  private readonly staleWorktreeAgeMs: number;
  private lastReport?: HealthReport;

  constructor(options: HealthWatchdogOptions) {
    this.options = options;
    this.fetchFn = options.fetchImpl ?? fetch;
    this.tempDir = options.tempDir ?? tmpdir();
    this.staleWorktreeAgeMs = options.staleWorktreeAgeMs ?? DEFAULT_STALE_WORKTREE_MS;
  }

  latest(): HealthReport | undefined {
    return this.lastReport;
  }

  async runOnce(): Promise<HealthReport> {
    const [database, localLlm, engine, endpoints, cleanedWorktrees] = await Promise.all([
      measure('database', () => this.options.checkDatabase()),
      this.checkLocalLlm(),
      this.checkEngineHealth(),
      Promise.all((this.options.endpoints ?? []).map((endpoint) => this.checkHttpEndpoint(endpoint))),
      this.cleanStaleWorktrees(),
    ]);

    const services: readonly ServiceHealth[] = [database, localLlm, engine, ...endpoints];
    const failing = services.filter((service) => !service.ok);
    const healthy = failing.length === 0;
    const summary = healthy
      ? 'All monitored services are healthy.'
      : await this.summarizeFailure(failing, localLlm.ok);

    const report: HealthReport = {
      checkedAt: new Date().toISOString(),
      healthy,
      services,
      cleanedWorktrees,
      summary,
    };
    this.lastReport = report;
    return report;
  }

  private async checkLocalLlm(): Promise<ServiceHealth> {
    const backend = this.options.localLlmBackend ?? (process.env['LOCAL_LLM_BACKEND'] === 'ollama' ? 'ollama' : 'mlx');
    const baseUrl = (
      this.options.localLlmUrl ??
      process.env['LOCAL_LLM_URL'] ??
      (backend === 'mlx' ? 'http://127.0.0.1:11435' : 'http://127.0.0.1:11434')
    ).replace(/\/+$/, '');
    const probeUrl = backend === 'mlx' ? `${baseUrl}/v1/models` : `${baseUrl}/api/tags`;
    return this.checkHttpEndpoint({ name: 'local-llm', url: probeUrl });
  }

  private async checkEngineHealth(): Promise<ServiceHealth> {
    const started = Date.now();
    try {
      const status = await this.options.checkEngine();
      const latencyMs = Date.now() - started;
      if (status.runningCount === 0) {
        return { name: 'ibid-langgraph', ok: false, latencyMs, detail: 'No running engine process' };
      }
      return {
        name: 'ibid-langgraph',
        ok: true,
        latencyMs,
        detail: status.needsRestart ? `${status.runningCount} running (restart pending)` : `${status.runningCount} running`,
      };
    } catch (error) {
      return {
        name: 'ibid-langgraph',
        ok: false,
        latencyMs: Date.now() - started,
        detail: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private async checkHttpEndpoint(endpoint: EndpointCheck): Promise<ServiceHealth> {
    const started = Date.now();
    try {
      const response = await this.fetchFn(endpoint.url, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
      const latencyMs = Date.now() - started;
      return response.ok
        ? { name: endpoint.name, ok: true, latencyMs }
        : { name: endpoint.name, ok: false, latencyMs, detail: `HTTP ${response.status}` };
    } catch (error) {
      return {
        name: endpoint.name,
        ok: false,
        latencyMs: Date.now() - started,
        detail: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private async cleanStaleWorktrees(): Promise<string[]> {
    const cleaned: string[] = [];
    const cutoff = Date.now() - this.staleWorktreeAgeMs;
    const entries = await readdir(this.tempDir).catch(() => [] as string[]);
    for (const entry of entries) {
      if (!entry.startsWith(WORKTREE_PREFIX)) {
        continue;
      }
      const fullPath = join(this.tempDir, entry);
      const info = await stat(fullPath).catch(() => undefined);
      if (info !== undefined && info.mtimeMs < cutoff) {
        await rm(fullPath, { recursive: true, force: true }).catch(() => undefined);
        cleaned.push(fullPath);
      }
    }
    if (cleaned.length > 0) {
      const prune = this.options.pruneWorktrees ?? (() => readCommand('git worktree prune', this.options.workspaceRoot).then(() => undefined));
      await prune().catch(() => undefined);
    }
    return cleaned;
  }

  private async summarizeFailure(failing: readonly ServiceHealth[], localLlmHealthy: boolean): Promise<string> {
    const fallback = failing.map((item) => `${item.name}: ${item.detail ?? 'unhealthy'}`).join('; ');
    if (!localLlmHealthy || this.options.localLlm === undefined) {
      return fallback;
    }
    const result = await this.options.localLlm.invokeStructured(
      IncidentSummarySchema,
      'Summarize these infrastructure health failures in one concise sentence. Return strict JSON only.',
      JSON.stringify(failing),
    );
    return result.ok ? result.data.summary : fallback;
  }
}

async function measure(name: string, task: () => Promise<void>): Promise<ServiceHealth> {
  const started = Date.now();
  try {
    await task();
    return { name, ok: true, latencyMs: Date.now() - started };
  } catch (error) {
    return {
      name,
      ok: false,
      latencyMs: Date.now() - started,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

export function parseHealthEndpoints(raw = process.env['MONITOR_HEALTH_URLS'] ?? ''): EndpointCheck[] {
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
    .map((entry) => {
      const separator = entry.indexOf('=');
      if (separator > 0) {
        return { name: entry.slice(0, separator).trim(), url: entry.slice(separator + 1).trim() };
      }
      return { name: entry, url: entry };
    });
}
