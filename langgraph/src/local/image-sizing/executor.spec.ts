import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalLlmClient, type LocalLlmClient } from '../local-llm.js';
import { ImageSizingTurnCapError, ImageSizingUnavailableError, runImageSizing } from './executor.js';
import type { ScriptRunner } from './script-runner.js';

type Decision = { readonly tool: string; readonly arguments?: Record<string, unknown>; readonly summary?: string };

function scriptedLlm(decisions: readonly Decision[]): LocalLlmClient {
  const remaining = [...decisions];
  return {
    async invokeStructured(schema) {
      const next = remaining.shift() ?? { tool: 'list_images' };
      return { ok: true, data: schema.parse(next) };
    },
  };
}

function recordingRunner() {
  const calls: (readonly string[])[] = [];
  const run: ScriptRunner = async (args) => {
    calls.push(args);
    return JSON.stringify(args[0] === 'info' ? { width: 2000, height: 1000 } : { after: { width: 720, bytes: 1000 }, ssim: 0.99, kb: 1, meetsFloor: true });
  };
  return { calls, run };
}

describe('image sizing executor', () => {
  let folder = '';

  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), 'image-executor-'));
    writeFileSync(join(folder, 'hero.png'), 'x');
  });

  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  it('should run the tools the model picks and report the written files', async () => {
    const { calls, run } = recordingRunner();
    const llm = scriptedLlm([
      { tool: 'make_variant', arguments: { input: 'hero.png', output: 'hero-720w.webp', width: 720 } },
      { tool: 'finish', summary: 'done' },
    ]);

    const report = await runImageSizing({ request: '720 wide', folder, step: 'size-images' }, { llm, run, pictures: run });

    expect(report).toMatchObject({ summary: 'done', turns: 2 });
    expect(report.written.map((path) => path.endsWith('hero-720w.webp'))).toEqual([true]);
    expect(calls[0]).toEqual(expect.arrayContaining(['make', '--width', '720', '--format', 'webp']));
  });

  it('should write the four density files of a set', async () => {
    const { calls, run } = recordingRunner();
    const llm = scriptedLlm([{ tool: 'make_density_set', arguments: { input: 'hero.png', baseWidth: 300 } }, { tool: 'finish' }]);

    const report = await runImageSizing({ request: '1x to 3x', folder, step: 'size-images' }, { llm, run, pictures: run });

    expect(report.written.map((path) => path.split('/').at(-1))).toEqual(['hero-1x.webp', 'hero-1-75x.webp', 'hero-2x.webp', 'hero-3x.webp']);
    expect(calls.filter((args) => args[0] === 'make').map((args) => args[args.indexOf('--width') + 1])).toEqual(['300', '525', '600', '900']);
  });

  it('should never run a script for an unknown tool', async () => {
    const { calls, run } = recordingRunner();
    const llm = scriptedLlm([{ tool: 'shell', arguments: { command: 'rm -rf /' } }, { tool: 'finish' }]);

    const report = await runImageSizing({ request: 'x', folder, step: 'size-images' }, { llm, run, pictures: run });

    expect(calls).toEqual([]);
    expect(JSON.stringify(report.calls[0]?.outcome)).toContain('Unknown tool');
  });

  it('should never run a script for a path that escapes the folder', async () => {
    const { calls, run } = recordingRunner();
    const llm = scriptedLlm([
      { tool: 'image_info', arguments: { file: '../../etc/passwd' } },
      { tool: 'make_variant', arguments: { input: 'hero.png', output: '../out.webp', width: 720 } },
      { tool: 'finish' },
    ]);

    const report = await runImageSizing({ request: 'x', folder, step: 'size-images' }, { llm, run, pictures: run });

    expect(calls).toEqual([]);
    expect(report.written).toEqual([]);
    expect(report.calls.map((call) => JSON.stringify(call.outcome).includes('inside the images folder'))).toEqual([true, true]);
  });

  it('should refuse arguments the tool does not declare', async () => {
    const { calls, run } = recordingRunner();
    const llm = scriptedLlm([{ tool: 'image_info', arguments: { file: 'hero.png', extra: '; rm' } }, { tool: 'finish' }]);

    const report = await runImageSizing({ request: 'x', folder, step: 'size-images' }, { llm, run, pictures: run });

    expect(calls).toEqual([]);
    expect(JSON.stringify(report.calls[0]?.outcome)).toContain('Invalid arguments');
  });

  it('should stop at the turn cap', async () => {
    const { run } = recordingRunner();
    const llm = scriptedLlm(Array.from({ length: 10 }, () => ({ tool: 'list_images' })));

    await expect(runImageSizing({ request: 'x', folder, step: 'size-images' }, { llm, run, pictures: run, maxTurns: 3 })).rejects.toThrow(ImageSizingTurnCapError);
  });

  it('should fail clearly when the local model is disabled', async () => {
    const { run } = recordingRunner();
    const llm = createLocalLlmClient({ enabled: false });

    const failure = await runImageSizing({ request: 'x', folder, step: 'size-images' }, { llm, run, pictures: run }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ImageSizingUnavailableError);
    expect(failure instanceof Error ? failure.message : '').toContain('Do not do this work with Claude');
  });

  it('should fail clearly when the local model is unreachable', async () => {
    const { run } = recordingRunner();
    const llm = createLocalLlmClient({
      enabled: true,
      fetchImpl: async () => {
        throw new Error('connect ECONNREFUSED');
      },
    });

    await expect(runImageSizing({ request: 'x', folder, step: 'size-images' }, { llm, run, pictures: run })).rejects.toThrow('ECONNREFUSED');
  });
});
