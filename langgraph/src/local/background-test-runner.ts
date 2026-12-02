import { randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { readCommand, runCommand, type CommandOutcome } from '../checks/shell.js';
import type { Fingerprint } from '../checks/workspace-changes.js';
import { isUnitSpecFile } from '../domain/test-files.js';
import { compressCommandFailure } from './compress.js';
import type { LocalLlmClient } from './local-llm.js';

export type BackgroundJobStatus = 'queued' | 'running' | 'passed' | 'failed' | 'aborted';

export type EnqueueAction = 'queued' | 'queued-incremental' | 'restarted-on-collision' | 'skipped-cached';

export interface BackgroundTestRequest {
  readonly project: string;
  readonly command: string;
  readonly files?: readonly string[] | undefined;
  readonly storyId?: string | undefined;
  readonly useWorktree?: boolean | undefined;
}

export interface BackgroundTestJob {
  readonly jobId: string;
  readonly project: string;
  readonly command: string;
  readonly effectiveCommand: string;
  readonly files: readonly string[];
  readonly storyId?: string;
  readonly status: BackgroundJobStatus;
  readonly fingerprint: Fingerprint;
  readonly startedAt: string;
  readonly finishedAt?: string;
  readonly summary?: string;
  readonly notified: boolean;
}

export interface EnqueueResult {
  readonly action: EnqueueAction;
  readonly job: BackgroundTestJob;
  readonly abortedJobId?: string;
}

export interface WorktreeLease {
  readonly path: string;
  readonly cleanup: () => Promise<void>;
}

export interface BackgroundTestRunnerOptions {
  readonly workspaceRoot: string;
  readonly localLlm?: LocalLlmClient;
  readonly run?: (command: string, workingDirectory: string, signal?: AbortSignal) => Promise<CommandOutcome>;
  readonly fingerprintOf?: (files: readonly string[]) => Promise<Fingerprint>;
  readonly createWorktree?: (files: readonly string[]) => Promise<WorktreeLease>;
}

const NX_TEST_COMMAND = /^npx nx test \S+$/;

interface MutableJob {
  readonly jobId: string;
  readonly project: string;
  readonly command: string;
  readonly effectiveCommand: string;
  readonly files: readonly string[];
  readonly storyId?: string;
  status: BackgroundJobStatus;
  readonly fingerprint: Fingerprint;
  readonly startedAt: string;
  finishedAt?: string;
  summary?: string;
  notified: boolean;
  readonly controller: AbortController;
  readonly done: Promise<void>;
  resolveDone: () => void;
}

export class BackgroundTestRunner {
  private readonly jobs = new Map<string, MutableJob>();
  private readonly passedCache = new Map<string, MutableJob>();
  private readonly workspaceRoot: string;
  private readonly localLlm?: LocalLlmClient | undefined;
  private readonly run: (command: string, workingDirectory: string, signal?: AbortSignal) => Promise<CommandOutcome>;
  private readonly fingerprintOf: (files: readonly string[]) => Promise<Fingerprint>;
  private readonly createWorktree?: (files: readonly string[]) => Promise<WorktreeLease>;

  constructor(options: BackgroundTestRunnerOptions) {
    this.workspaceRoot = options.workspaceRoot;
    this.localLlm = options.localLlm;
    this.run = options.run ?? ((cmd, cwd, signal) => runCommand(cmd, cwd, '', signal));
    this.fingerprintOf = options.fingerprintOf ?? ((files) => hashFiles(this.workspaceRoot, files));
    this.createWorktree = options.createWorktree ?? ((files) => createGitWorktree(this.workspaceRoot, files));
  }

  async enqueue(request: BackgroundTestRequest): Promise<EnqueueResult> {
    const files = uniqueSorted(request.files ?? []);
    const active = this.activeJobFor(request.project);
    const trackedFiles = active ? uniqueSorted([...files, ...active.files]) : files;
    const currentFingerprint = await this.fingerprintOf(trackedFiles);
    const cacheKey = cacheKeyOf(request.project, request.command, files);
    const cached = this.passedCache.get(cacheKey);
    if (cached !== undefined && sameFingerprint(cached.fingerprint, currentFingerprint, files)) {
      return { action: 'skipped-cached', job: snapshotOf(cached) };
    }

    if (active === undefined) {
      const job = this.startJob(request, request.command, files, currentFingerprint);
      return { action: 'queued', job: snapshotOf(job) };
    }

    const activeChanged = active.files.filter((file) => currentFingerprint[file] !== active.fingerprint[file]);
    if (activeChanged.length === 0) {
      const newFiles = files.filter((file) => !active.files.includes(file) || currentFingerprint[file] !== active.fingerprint[file]);
      const incrementalFiles = newFiles.length > 0 ? newFiles : files;
      const effectiveCommand = narrowUnitCommand(request.command, incrementalFiles);
      const job = this.startJob(request, effectiveCommand, incrementalFiles, currentFingerprint);
      return { action: 'queued-incremental', job: snapshotOf(job) };
    }

    this.abortJob(active);
    const impactedFiles = activeChanged.every(isUnitSpecFile) ? activeChanged : files;
    const effectiveCommand = narrowUnitCommand(request.command, impactedFiles);
    const job = this.startJob(request, effectiveCommand, impactedFiles, currentFingerprint);
    return { action: 'restarted-on-collision', job: snapshotOf(job), abortedJobId: active.jobId };
  }

  drainCompleted(): BackgroundTestJob[] {
    const completed: BackgroundTestJob[] = [];
    for (const job of this.jobs.values()) {
      if ((job.status === 'passed' || job.status === 'failed') && !job.notified) {
        job.notified = true;
        completed.push(snapshotOf(job));
      }
    }
    return completed;
  }

  status(filter?: { readonly jobId?: string | undefined; readonly project?: string | undefined }): BackgroundTestJob[] {
    const list = [...this.jobs.values()];
    return list
      .filter((job) => (filter?.jobId ? job.jobId === filter.jobId : true))
      .filter((job) => (filter?.project ? job.project === filter.project : true))
      .map(snapshotOf);
  }

  async waitForAll(): Promise<void> {
    await Promise.all([...this.jobs.values()].map((job) => job.done));
  }

  private activeJobFor(project: string): MutableJob | undefined {
    for (const job of this.jobs.values()) {
      if (job.project === project && (job.status === 'queued' || job.status === 'running')) {
        return job;
      }
    }
    return undefined;
  }

  private abortJob(job: MutableJob): void {
    job.controller.abort();
    job.status = 'aborted';
    job.finishedAt = new Date().toISOString();
    job.summary = 'Aborted due to colliding edit.';
    job.resolveDone();
  }

  private startJob(
    request: BackgroundTestRequest,
    effectiveCommand: string,
    files: readonly string[],
    fingerprint: Fingerprint,
  ): MutableJob {
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    const job: MutableJob = {
      jobId: randomUUID().slice(0, 8),
      project: request.project,
      command: request.command,
      effectiveCommand,
      files,
      ...(request.storyId ? { storyId: request.storyId } : {}),
      status: 'running',
      fingerprint,
      startedAt: new Date().toISOString(),
      notified: false,
      controller: new AbortController(),
      done,
      resolveDone,
    };
    this.jobs.set(job.jobId, job);
    void this.executeJob(job, request.useWorktree ?? false);
    return job;
  }

  private async executeJob(job: MutableJob, useWorktree: boolean): Promise<void> {
    let lease: WorktreeLease | undefined;
    try {
      const workingDirectory = useWorktree && this.createWorktree ? (lease = await this.createWorktree(job.files)).path : this.workspaceRoot;
      if (job.controller.signal.aborted) {
        return;
      }
      const outcome = await this.run(job.effectiveCommand, workingDirectory, job.controller.signal);
      if (job.controller.signal.aborted) {
        return;
      }
      job.finishedAt = new Date().toISOString();
      if (outcome.succeeded) {
        job.status = 'passed';
        job.summary = 'Passed';
        this.passedCache.set(cacheKeyOf(job.project, job.command, job.files), job);
        return;
      }
      job.status = 'failed';
      job.summary = await compressCommandFailure(job.effectiveCommand, outcome.outputTail, this.localLlm);
    } catch (error) {
      if (!job.controller.signal.aborted) {
        job.status = 'failed';
        job.finishedAt = new Date().toISOString();
        job.summary = error instanceof Error ? error.message : String(error);
      }
    } finally {
      if (lease !== undefined) {
        await lease.cleanup().catch(() => undefined);
      }
      job.resolveDone();
    }
  }
}

function snapshotOf(job: MutableJob): BackgroundTestJob {
  return {
    jobId: job.jobId,
    project: job.project,
    command: job.command,
    effectiveCommand: job.effectiveCommand,
    files: job.files,
    ...(job.storyId ? { storyId: job.storyId } : {}),
    status: job.status,
    fingerprint: job.fingerprint,
    startedAt: job.startedAt,
    ...(job.finishedAt ? { finishedAt: job.finishedAt } : {}),
    ...(job.summary ? { summary: job.summary } : {}),
    notified: job.notified,
  };
}

function uniqueSorted(files: readonly string[]): string[] {
  return [...new Set(files)].sort();
}

function cacheKeyOf(project: string, command: string, files: readonly string[]): string {
  return `${project}::${command}::${files.join(',')}`;
}

function sameFingerprint(left: Fingerprint, right: Fingerprint, files: readonly string[]): boolean {
  return files.every((file) => left[file] === right[file]);
}

export function narrowUnitCommand(baseCommand: string, files: readonly string[]): string {
  if (!NX_TEST_COMMAND.test(baseCommand) || files.length === 0) {
    return baseCommand;
  }
  if (!files.every((file) => !/\s/.test(file) && isUnitSpecFile(file))) {
    return baseCommand;
  }
  return `${baseCommand} ${files.map((file) => `--include=${file}`).join(' ')}`;
}

async function hashFiles(workspaceRoot: string, files: readonly string[]): Promise<Fingerprint> {
  const entries = await Promise.all(
    files.map(async (file) => {
      try {
        const content = await readFile(join(workspaceRoot, file));
        return [file, createHash('sha256').update(content).digest('hex')] as const;
      } catch {
        return [file, 'missing'] as const;
      }
    }),
  );
  return Object.fromEntries(entries);
}

const SUBMODULE_PATH = /^\s*path\s*=\s*(.+)$/gm;

async function readSubmodulePaths(workspaceRoot: string): Promise<string[]> {
  const gitmodules = await readFile(join(workspaceRoot, '.gitmodules'), 'utf8').catch(() => '');
  return [...gitmodules.matchAll(SUBMODULE_PATH)].flatMap((match) =>
    match[1] === undefined ? [] : [match[1].trim()],
  );
}

async function createGitWorktree(workspaceRoot: string, files: readonly string[]): Promise<WorktreeLease> {
  const worktreeDir = await mkdtemp(join(tmpdir(), 'ibid-bg-test-'));
  await readCommand(`git worktree add --detach "${worktreeDir}" HEAD`, workspaceRoot);
  const submodules = await readSubmodulePaths(workspaceRoot);
  const activeSubmodules: string[] = [];

  for (const sub of submodules) {
    const sourceSub = join(workspaceRoot, sub);
    const targetSub = join(worktreeDir, sub);
    await rm(targetSub, { recursive: true, force: true }).catch(() => undefined);
    const touched = files.some((file) => file === sub || file.startsWith(`${sub}/`));
    if (touched) {
      await readCommand(`git worktree add --detach "${targetSub}" HEAD`, sourceSub);
      activeSubmodules.push(sub);
    } else {
      await symlink(sourceSub, targetSub).catch(() => undefined);
    }
  }

  await Promise.all(
    files.map(async (file) => {
      const source = join(workspaceRoot, file);
      const target = join(worktreeDir, file);
      try {
        await mkdir(dirname(target), { recursive: true });
        await cp(source, target, { force: true });
      } catch {
        await rm(target, { force: true }).catch(() => undefined);
      }
    }),
  );
  await symlink(join(workspaceRoot, 'node_modules'), join(worktreeDir, 'node_modules')).catch(() => undefined);
  return {
    path: worktreeDir,
    cleanup: async () => {
      for (const sub of activeSubmodules) {
        await readCommand(`git worktree remove --force "${join(worktreeDir, sub)}"`, join(workspaceRoot, sub)).catch(
          () => undefined,
        );
      }
      await readCommand(`git worktree remove --force "${worktreeDir}"`, workspaceRoot).catch(() => undefined);
      await rm(worktreeDir, { recursive: true, force: true }).catch(() => undefined);
    },
  };
}
