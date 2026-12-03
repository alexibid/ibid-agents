import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { MemorySaver } from '@langchain/langgraph';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AgentRunFlow } from './agent-run-flow.js';
import { agentFlowsIn } from './definition.js';

const SKILLS = resolve(import.meta.dirname, '..', '..', '..', 'skills');
const SCRIPT = join(SKILLS, 'image-editor', 'scripts', 'pictures.py');
const FILE = import.meta.filename;

async function startedRun(agent: string) {
  const flow = new AgentRunFlow(await agentFlowsIn(SKILLS), new MemorySaver());
  const { runId } = await flow.start(agent, 'sharper pictures');
  return { flow, submit: (handBack: object) => flow.submit(runId, handBack) };
}

describe('image editor flow', () => {
  it('should replace only after the user approved the comparison', async () => {
    const { submit } = await startedRun('image-editor');
    const handBacks = [
      { work: 'replacing', request: 'sharper' },
      { pictures: ['a'], tooSmall: ['a'] },
      { upscaled: [FILE], report: ['b'] },
      { images: [FILE], imageReport: ['c'] },
      { comparisons: [FILE], findings: ['d'] },
      { userApproved: true, userWords: 'yes', approvedPictures: ['a'] },
      { replacedFiles: [FILE], checks: ['e'] },
    ];
    const handedOut: string[] = [];
    let status = 'working';
    for (const handBack of handBacks) {
      const report = await submit(handBack);
      handedOut.push(report.next === 'nothing' ? 'nothing' : report.next.step);
      status = report.status;
    }

    expect(handedOut).toEqual(['inspect', 'upscale', 'size-images', 'compare', 'approval', 'replace', 'nothing']);
    expect(status).toBe('finished');
  });

  it('should skip comparison, approval and replacement for sizing work', async () => {
    const { submit } = await startedRun('image-editor');
    await submit({ work: 'sizing', request: 'sets' });
    await submit({ pictures: ['a'], tooSmall: [] });
    await submit({ upscaled: [], report: [] });

    const last = await submit({ images: [FILE], imageReport: ['c'] });
    expect(last).toMatchObject({ status: 'finished', next: 'nothing' });
  });

  it('should reject a work that is not declared', async () => {
    const { submit } = await startedRun('image-editor');

    expect(await submit({ work: 'drawing', request: 'a logo' })).toMatchObject({ next: { step: 'kind', lastResult: { passed: false } } });
  });

  it('should run every image step locally and nothing else', async () => {
    const definition = (await agentFlowsIn(SKILLS)).find((candidate) => candidate.agent === 'image-editor');
    const steps = definition?.steps ?? [];

    expect(steps.filter((step) => step.executor === 'local-image').map((step) => step.id)).toEqual(['inspect', 'upscale', 'size-images', 'compare', 'replace']);
    expect(steps.filter((step) => step.executor === undefined).map((step) => step.id)).toEqual(['kind', 'approval']);
  });
});

describe('content creator flow', () => {
  it('should only create, delegate and verify images, never edit them', async () => {
    const definition = (await agentFlowsIn(SKILLS)).find((candidate) => candidate.agent === 'content-creator');
    const steps = definition?.steps ?? [];

    expect(steps.some((step) => step.executor !== undefined)).toBe(false);
    expect(steps.map((step) => step.id).filter((id) => /image|picture|upscale|replace/.test(id))).toEqual(['delegate-images', 'verify-images']);
    expect(definition?.route).toBeUndefined();
  });

  it('should hand out the brief first', async () => {
    const { flow } = await startedRun('content-creator');

    expect(await flow.report((await flow.start('content-creator', 'x')).runId)).toMatchObject({ next: { step: 'brief' } });
  });
});

describe('picture comparison script', () => {
  let folder = '';
  const file = (name: string) => join(folder, name);
  const picture = (name: string, width: number, height: number) =>
    execFileSync('python3', ['-c', `from PIL import Image; Image.new("RGB", (${width}, ${height})).save("${file(name)}")`]);
  const compare = (after: string, output: string) =>
    spawnSync('python3', [SCRIPT, 'compare', file('before.webp'), file(after), output], { encoding: 'utf8' });

  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), 'pictures-'));
    mkdirSync(file('repository/.git'), { recursive: true });
    picture('before.webp', 54, 105);
    picture('same.webp', 216, 420);
    picture('stretched.webp', 216, 300);
  });

  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  it('should draw the comparison of a candidate that keeps the ratio', () => {
    expect(compare('same.webp', file('comparison.png')).status).toBe(0);
  });

  it('should reject a candidate that is distorted or cropped', () => {
    expect(compare('stretched.webp', file('comparison.png')).stderr).toContain('distorted or cropped');
  });

  it('should refuse to write a preview inside a git repository', () => {
    expect(compare('same.webp', file('repository/comparison.png')).stderr).toContain('inside a git repository');
  });
});
