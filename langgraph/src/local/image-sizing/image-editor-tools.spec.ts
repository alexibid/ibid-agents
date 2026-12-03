import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { imagesRootOf } from './allow-list.js';
import { densitySuffix, widthAt } from './densities.js';
import { pythonScriptRunner, type ScriptRunner } from './script-runner.js';
import { runImageTool } from './tools.js';

const SCRIPTS = resolve(import.meta.dirname, '..', '..', '..', '..', 'skills', 'image-editor', 'scripts');
const FAKE_UPSCAYL = `#!/usr/bin/env python3
import sys
from PIL import Image
arguments = sys.argv[1:]
source, result = arguments[arguments.index("-i") + 1], arguments[arguments.index("-o") + 1]
image = Image.open(source)
image.resize((image.width * 4, image.height * 4)).save(result)
`;

function recordingRunner(sourceWidth: number) {
  const calls: (readonly string[])[] = [];
  const run: ScriptRunner = async (args) => {
    calls.push(args);
    return JSON.stringify(args[0] === 'info' ? { width: sourceWidth } : { after: { width: 1 } });
  };
  return { calls, run };
}

describe('image editor tools', () => {
  let base = '';
  let root = '';

  beforeAll(async () => {
    base = mkdtempSync(join(tmpdir(), 'image-editor-'));
    mkdirSync(join(base, 'images'));
    mkdirSync(join(base, 'scratch'));
    mkdirSync(join(base, 'upscayl', 'bin'), { recursive: true });
    writeFileSync(join(base, 'upscayl', 'bin', 'upscayl-bin'), FAKE_UPSCAYL);
    chmodSync(join(base, 'upscayl', 'bin', 'upscayl-bin'), 0o755);
    writeFileSync(join(base, 'images', 'hero.png'), 'x');
    writeFileSync(join(base, 'images', 'old.webp'), 'old');
    writeFileSync(join(base, 'images', 'new.webp'), 'new');
    writeFileSync(join(base, 'images', 'taken-1-75x.webp'), 'x');
    writeFileSync(join(base, 'images', 'taken.png'), 'x');
    root = await imagesRootOf(join(base, 'images'));
  });

  afterAll(() => rmSync(base, { recursive: true, force: true }));

  it('should name the 1.75x file with a dash and never a dot', () => {
    expect([1, 1.75, 2, 3].map((density) => densitySuffix(density as 1))).toEqual(['1x', '1-75x', '2x', '3x']);
  });

  it('should give the mobile and desktop widths of the convention', () => {
    const widths = (base: number) => [1, 1.75, 2, 3].map((density) => widthAt(base, density as 1));
    expect(widths(375)).toEqual([375, 656, 750, 1125]);
    expect(widths(750)).toEqual([750, 1313, 1500, 2250]);
  });

  it('should make the four files of a set with the 1-75x name and no 4x', async () => {
    const { calls, run } = recordingRunner(2000);

    const outcome = await runImageTool('make_density_set', { input: 'hero.png', baseWidth: 375 }, { root, run, pictures: run });

    expect(outcome.written.map((path) => path.split('/').at(-1))).toEqual(['hero-1x.webp', 'hero-1-75x.webp', 'hero-2x.webp', 'hero-3x.webp']);
    expect(calls.filter((args) => args[0] === 'make').map((args) => args[args.indexOf('--width') + 1])).toEqual(['375', '656', '750', '1125']);
    expect(calls.every((args) => args[0] === 'info' || args.includes('--min-ssim'))).toBe(true);
  });

  it('should report a source that is too small and write nothing', async () => {
    const { calls, run } = recordingRunner(1000);

    await expect(runImageTool('make_density_set', { input: 'hero.png', baseWidth: 375 }, { root, run, pictures: run })).rejects.toThrow(
      /1000 px wide.*1125.*upscale_image/s,
    );
    expect(calls.map((args) => args[0])).toEqual(['info']);
  });

  it('should never overwrite a file of the set', async () => {
    const { calls, run } = recordingRunner(2000);
    writeFileSync(join(root, 'taken.png'), 'x');
    writeFileSync(join(root, 'taken-1-75x.webp'), 'x');

    await expect(runImageTool('make_density_set', { input: 'taken.png', baseWidth: 412 }, { root, run, pictures: run })).rejects.toThrow('already exists');
    expect(calls).toEqual([]);
  });

  it('should send an upscale to the pictures script with validated arguments only', async () => {
    const { calls, run } = recordingRunner(500);

    await runImageTool('upscale_image', { input: 'hero.png', output: 'hero-up.webp', minWidth: 1648 }, { root, run, pictures: run });

    expect(calls[0]).toEqual(['enlarge', join(root, 'hero.png'), join(root, 'hero-up.webp'), '--min-width', '1648', '--model', 'upscayl-standard-4x']);
  });

  it('should refuse an upscale model that is not on the list, an escaping path and an existing output', async () => {
    const { calls, run } = recordingRunner(500);
    const context = { root, run, pictures: run };

    await expect(runImageTool('upscale_image', { input: 'hero.png', output: 'a.webp', minWidth: 900, model: '../evil' }, context)).rejects.toThrow();
    await expect(runImageTool('upscale_image', { input: '../hero.png', output: 'a.webp', minWidth: 900 }, context)).rejects.toThrow('inside the images folder');
    await expect(runImageTool('upscale_image', { input: 'hero.png', output: 'new.webp', minWidth: 900 }, context)).rejects.toThrow('already exists');
    expect(calls).toEqual([]);
  });

  describe('with a fake Upscayl', () => {
    const picture = (name: string, width: number, height: number) =>
      pythonScriptRunner('-c', 60_000)([`from PIL import Image; Image.new("RGB", (${width}, ${height}), "teal").save("${join(root, name)}")`]);
    const enlarge = async (output: string, minWidth: number) => {
      process.env['UPSCAYL_RESOURCES'] = join(base, 'upscayl');
      const run = pythonScriptRunner(join(SCRIPTS, 'pictures.py'), 60_000);
      return runImageTool('upscale_image', { input: 'small.webp', output, minWidth }, { root, run, pictures: run });
    };

    beforeAll(async () => {
      await picture('small.webp', 100, 50);
    });

    afterAll(() => {
      delete process.env['UPSCAYL_RESOURCES'];
    });

    it('should enlarge to the width asked, keeping the ratio', async () => {
      const outcome = await enlarge('small-up.webp', 300);

      expect(outcome.report).toMatchObject({ after: { width: 300, height: 150 } });
    });

    it('should refuse to overwrite and to enlarge past 4x or when not needed', async () => {
      await expect(enlarge('small-up.webp', 300)).rejects.toThrow();
      await expect(enlarge('small-huge.webp', 900)).rejects.toThrow(/cannot reach/);
      await expect(enlarge('small-same.webp', 100)).rejects.toThrow(/nothing to enlarge/);
      expect(existsSync(join(root, 'small-huge.webp'))).toBe(false);
    });
  });

  describe('quality floor', () => {
    it('should keep the smallest file above the floor and report width, kb and score', async () => {
      const run = pythonScriptRunner(join(SCRIPTS, 'images.py'), 60_000);
      await pythonScriptRunner('-c', 60_000)([
        `from PIL import Image; Image.radial_gradient("L").resize((900, 600)).convert("RGB").save("${join(root, 'grad.png')}")`,
      ]);

      const outcome = await runImageTool('make_variant', { input: 'grad.png', output: 'grad-412.webp', width: 412, minSsim: 0.97 }, { root, run, pictures: run });

      expect(outcome.report).toMatchObject({ after: { width: 412 }, meetsFloor: true });
      expect((outcome.report as { ssim: number }).ssim).toBeGreaterThanOrEqual(0.97);
      expect(typeof (outcome.report as { kb: number }).kb).toBe('number');
    });

    it('should say when no quality reaches the floor', async () => {
      const run = pythonScriptRunner(join(SCRIPTS, 'images.py'), 60_000);
      await pythonScriptRunner('-c', 60_000)([
        `import numpy; from PIL import Image; Image.fromarray((numpy.random.default_rng(1).random((300, 400, 3)) * 255).astype("uint8")).save("${join(root, 'noise.png')}")`,
      ]);

      const report = JSON.parse(await run(['make', join(root, 'noise.png'), join(root, 'noise-400.webp'), '--min-ssim', '0.999999']));

      expect(report).toMatchObject({ meetsFloor: false });
    });
  });

  describe('review tools', () => {
    it('should copy a candidate over a picture of the same format only', async () => {
      const { run } = recordingRunner(1);
      const context = { root, run, pictures: run };

      await runImageTool('replace_picture', { candidate: 'new.webp', target: 'old.webp' }, context);
      await expect(runImageTool('replace_picture', { candidate: 'hero.png', target: 'old.webp' }, context)).rejects.toThrow('same format');

      expect(readFileSync(join(root, 'old.webp'), 'utf8')).toBe('new');
    });

    it('should refuse a comparison without a scratch folder', async () => {
      const { run } = recordingRunner(1);

      await expect(
        runImageTool('compare_pictures', { before: 'old.webp', after: 'new.webp', output: 'c.png' }, { root, run, pictures: run }),
      ).rejects.toThrow('scratch');
    });

    it('should draw the comparison into the scratch folder only', async () => {
      const { calls, run } = recordingRunner(1);
      const context = { root, run, pictures: run, scratch: join(base, 'scratch') };

      const outcome = await runImageTool('compare_pictures', { before: 'old.webp', after: 'new.webp', output: 'c.png' }, context);
      await expect(runImageTool('compare_pictures', { before: 'old.webp', after: 'new.webp', output: '../c.png' }, context)).rejects.toThrow();

      expect(outcome.written[0]).toContain('scratch');
      expect(calls).toHaveLength(1);
    });
  });
});
