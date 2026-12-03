import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { MemorySaver } from '@langchain/langgraph';
import { afterAll, describe, expect, it } from 'vitest';
import { AgentRunFlow } from '../../agent-runs/agent-run-flow.js';
import { agentFlowsIn, definitionOf } from '../../agent-runs/definition.js';
import type { LocalLlmClient } from '../local-llm.js';
import { NotLocalImageStepError, sizeImagesForRun } from './register.js';

const SKILLS = resolve(import.meta.dirname, '..', '..', '..', '..', 'skills');
const FINISHES: LocalLlmClient = { invokeStructured: async (schema) => ({ ok: true, data: schema.parse({ tool: 'finish', summary: 'ok' }) }) };
const DEPENDENCIES = { llm: FINISHES, run: async () => '{}', pictures: async () => '{}' };

function twoStepFlow() {
  const step = (id: string, extra: object = {}) => ({ id, name: id, doneBy: 'x', task: id, fields: { text: 'text' }, ...extra });
  const text = JSON.stringify({ title: 'X', steps: [step('plain'), step('sizing', { executor: 'local-image' })] });
  return new AgentRunFlow([definitionOf('x', text, '/skill.md')], new MemorySaver());
}

describe('local image routing', () => {
  const folders: string[] = [];
  const imagesFolder = () => {
    const folder = mkdtempSync(join(tmpdir(), 'image-routing-'));
    folders.push(folder);
    return folder;
  };

  afterAll(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

  it('should refuse a step that is not marked', async () => {
    const flow = twoStepFlow();
    const { runId } = await flow.start('x', 'go');

    await expect(sizeImagesForRun(flow, { runId, folder: imagesFolder(), request: 'r' }, DEPENDENCIES)).rejects.toThrow(NotLocalImageStepError);
  });

  it('should run the marked step locally', async () => {
    const flow = twoStepFlow();
    const { runId } = await flow.start('x', 'go');
    await flow.submit(runId, { text: 'done' });

    const report = await sizeImagesForRun(flow, { runId, folder: imagesFolder(), request: 'r' }, DEPENDENCIES);

    expect(report.summary).toBe('ok');
  });

  it('should mark only the marked step in the instruction', async () => {
    const flow = twoStepFlow();
    const { runId } = await flow.start('x', 'go');
    const plain = await flow.report(runId);
    const marked = await flow.submit(runId, { text: 'done' });

    expect(plain.next).not.toHaveProperty('executor');
    expect(marked.next).toMatchObject({ step: 'sizing', executor: 'local-image' });
    expect(marked.next === 'nothing' ? '' : marked.next.executorNote).toContain('run_local_image_sizing');
  });

  it('should mark only the image sizing steps of the shipped flows', async () => {
    const definitions = await agentFlowsIn(SKILLS);
    const marked = definitions.flatMap((definition) => definition.steps.filter((step) => step.executor !== undefined).map((step) => `${definition.agent}/${step.id}`));

    expect(marked).toEqual(['image-editor/inspect', 'image-editor/upscale', 'image-editor/size-images', 'image-editor/compare', 'image-editor/replace']);
  });
});
