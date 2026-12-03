import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { imagesRootOf } from './allow-list.js';
import type { LocalLlmClient } from '../local-llm.js';
import { runImageSizing } from './executor.js';
import type { ScriptRunner } from './script-runner.js';
import { runImageTool } from './tools.js';

const FILLER_COUNT = 250;

describe('listing images in a large folder', () => {
  let folder = '';
  let root = '';
  const run: ScriptRunner = async () => '{}';

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'image-list-'));
    for (let index = 0; index < FILLER_COUNT; index += 1) {
      writeFileSync(join(folder, `architecture-${String(index).padStart(3, '0')}.webp`), 'x');
    }
    writeFileSync(join(folder, 'papikapi-feature-mobile.webp'), 'x');
    writeFileSync(join(folder, 'papikapi-feature-mobile-2x.webp'), 'x');
    writeFileSync(join(folder, 'papikapi-feature-mobile-372x726.avif'), 'x');
    root = await imagesRootOf(folder);
  });

  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  it('should find files past the listing limit with a match pattern', async () => {
    const { report } = await runImageTool('list_images', { match: 'papikapi-feature-mobile*.webp' }, { root, run, pictures: run });

    expect(report).toEqual({ total: 2, files: ['papikapi-feature-mobile-2x.webp', 'papikapi-feature-mobile.webp'] });
  });

  it('should report the real total when the list is cut', async () => {
    const { report } = await runImageTool('list_images', {}, { root, run, pictures: run });

    expect(report).toMatchObject({ total: FILLER_COUNT + 3 });
    expect((report as { files: string[] }).files).toHaveLength(200);
  });

  it('should answer a repeated call with an error instead of running it again', async () => {
    const decisions = [{ tool: 'list_images' }, { tool: 'list_images' }, { tool: 'finish', summary: 'done' }];
    const llm: LocalLlmClient = {
      async invokeStructured(schema) {
        return { ok: true, data: schema.parse(decisions.shift()) };
      },
    };

    const report = await runImageSizing({ request: 'x', folder, step: 'inspect' }, { llm, run, pictures: run });

    expect(JSON.stringify(report.calls[1]?.outcome)).toContain('already made');
  });
});
