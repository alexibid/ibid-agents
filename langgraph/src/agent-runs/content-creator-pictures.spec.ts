import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { MemorySaver } from '@langchain/langgraph';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AgentRunFlow } from './agent-run-flow.js';
import { agentFlowsIn, definitionOf } from './definition.js';

const SKILLS = resolve(import.meta.dirname, '..', '..', '..', 'skills');
const SCRIPT = join(SKILLS, 'content-creator', 'scripts', 'pictures.py');
const FILE = import.meta.filename;

async function startedRun() {
  const flow = new AgentRunFlow(await agentFlowsIn(SKILLS), new MemorySaver());
  const { runId } = await flow.start('content-creator', 'sharper pictures');
  return { flow, submit: (handBack: object) => flow.submit(runId, handBack) };
}

describe('content creator picture work', () => {
  it('should skip research and writing and replace only after the user approved', async () => {
    const { submit } = await startedRun();
    const handBacks = [
      { work: 'pictures', request: 'sharper' },
      { pictures: ['a'], requirements: ['b'], conflicts: 'none' },
      { methods: ['upscale'] },
      { candidates: [FILE], report: ['c'] },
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

    expect(handedOut).toEqual(['picture-requirements', 'picture-method', 'picture-produce', 'picture-compare', 'picture-approval', 'replace', 'nothing']);
    expect(status).toBe('finished');
  });

  it('should hand out the brief for writing work', async () => {
    const { submit } = await startedRun();

    expect(await submit({ work: 'writing', request: 'an article' })).toMatchObject({ next: { step: 'brief' } });
  });

  it('should reject a work that is not declared', async () => {
    const { submit } = await startedRun();

    expect(await submit({ work: 'video', request: 'a clip' })).toMatchObject({ next: { step: 'kind', lastResult: { passed: false } } });
  });

  it('should finish a route without running the steps of the other one', async () => {
    const step = (id: string, onlyFor?: string) => ({ id, name: id, doneBy: 'x', task: id, fields: { work: 'text' }, ...(onlyFor ? { onlyFor } : {}) });
    const text = JSON.stringify({ title: 'X', route: { step: 'a', field: 'work', values: ['b', 'c'] }, steps: [step('a'), step('b', 'b'), step('c', 'c')] });
    const flow = new AgentRunFlow([definitionOf('x', text, '/skill.md')], new MemorySaver());
    const { runId } = await flow.start('x', 'go');
    await flow.submit(runId, { work: 'b' });

    expect(await flow.submit(runId, { work: 'done' })).toMatchObject({ status: 'finished', next: 'nothing' });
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
