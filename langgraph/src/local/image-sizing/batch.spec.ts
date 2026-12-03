import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { imagesRootOf } from './allow-list.js';
import { BATCH_LIMIT, runImageBatch } from './batch.js';
import type { ScriptRunner } from './script-runner.js';

function fakeRunner(meetsFloor: (width: number) => boolean) {
  const calls: (readonly string[])[] = [];
  let running = 0;
  let peak = 0;
  const run: ScriptRunner = async (args) => {
    calls.push(args);
    running += 1;
    peak = Math.max(peak, running);
    await new Promise((resolve) => setTimeout(resolve, 5));
    running -= 1;
    const width = Number(args[args.indexOf('--width') + 1]);
    return JSON.stringify({ after: { width, height: width * 2 }, kb: 1.5, ssim: 0.96, meetsFloor: meetsFloor(width) });
  };
  return { calls, run, peak: () => peak };
}

describe('image batch', () => {
  let base = '';
  let context: { root: string; run: ScriptRunner; pictures: ScriptRunner };

  beforeAll(async () => {
    base = mkdtempSync(join(tmpdir(), 'image-batch-'));
    writeFileSync(join(base, 'hero-4x.webp'), 'x');
    writeFileSync(join(base, 'taken.webp'), 'x');
    context = { root: await imagesRootOf(base), run: fakeRunner(() => true).run, pictures: async () => '{}' };
  });

  afterAll(() => rmSync(base, { recursive: true, force: true }));

  it('should make every job without a model and report compact results', async () => {
    const runner = fakeRunner(() => true);
    const jobs = [375, 656, 750].map((width) => ({ input: 'hero-4x.webp', output: `hero-mobile-${width}.webp`, width, minSsim: 0.95 }));

    const report = await runImageBatch(jobs, { ...context, run: runner.run });

    expect(report).toMatchObject({ total: 3, failed: 0, belowFloor: [] });
    expect(report.written.map((path) => path.split('/').at(-1)).sort()).toEqual(['hero-mobile-375.webp', 'hero-mobile-656.webp', 'hero-mobile-750.webp']);
    expect(report.entries[0]).toEqual({ output: 'hero-mobile-375.webp', ok: true, result: { width: 375, height: 750, kb: 1.5, ssim: 0.96, meetsFloor: true } });
  });

  it('should run the jobs in parallel but never more than eight at once', async () => {
    const runner = fakeRunner(() => true);
    const jobs = Array.from({ length: 40 }, (_, index) => ({ input: 'hero-4x.webp', output: `hero-${index}.webp`, width: 100 + index }));

    await runImageBatch(jobs, { ...context, run: runner.run });

    expect(runner.peak()).toBeGreaterThan(1);
    expect(runner.peak()).toBeLessThanOrEqual(8);
  });

  it('should keep going when one job fails and name the files below the floor', async () => {
    const runner = fakeRunner((width) => width !== 656);
    const jobs = [
      { input: 'hero-4x.webp', output: 'hero-a.webp', width: 375 },
      { input: 'hero-4x.webp', output: 'taken.webp', width: 375 },
      { input: 'hero-4x.webp', output: 'hero-b.webp', width: 656 },
    ];

    const report = await runImageBatch(jobs, { ...context, run: runner.run });

    expect(report).toMatchObject({ total: 3, failed: 1, belowFloor: ['hero-b.webp'] });
    expect(report.entries[1]).toMatchObject({ output: 'taken.webp', ok: false });
    expect(String(report.entries[1]?.result)).toContain('already exists');
  });

  it('should refuse a crop and a path outside the folder', async () => {
    const runner = fakeRunner(() => true);
    const jobs = [
      { input: 'hero-4x.webp', output: 'crop.webp', width: 375, aspect: '16:9' },
      { input: 'hero-4x.webp', output: '../escape.webp', width: 375 },
    ];

    const report = await runImageBatch(jobs, { ...context, run: runner.run });

    expect(report.failed).toBe(2);
    expect(runner.calls).toEqual([]);
  });

  it('should refuse an empty batch and one over the limit', async () => {
    await expect(runImageBatch([], context)).rejects.toThrow('between 1 and');
    await expect(runImageBatch(new Array(BATCH_LIMIT + 1).fill({}), context)).rejects.toThrow('between 1 and');
  });
});
