import { readdir } from 'node:fs/promises';
import { basename, dirname, extname, join, relative } from 'node:path';
import { z } from 'zod';
import { existingFileInside, ForbiddenImageToolError, newWebpInside, TOOL_ARGUMENTS, type ImageToolName } from './allow-list.js';
import { pictureReplaced, picturesCompared } from './review-tools.js';
import { DENSITIES, densitySuffix, widthAt } from './densities.js';
import type { ScriptRunner } from './script-runner.js';

export interface ImageToolContext {
  readonly root: string;
  readonly run: ScriptRunner;
  readonly pictures: ScriptRunner;
  readonly scratch?: string;
}

export interface ImageToolOutcome {
  readonly report: unknown;
  readonly written: readonly string[];
}

type ToolArguments<Name extends ImageToolName> = ReturnType<(typeof TOOL_ARGUMENTS)[Name]['parse']>;

const IMAGE_EXTENSIONS = new Set(['.webp', '.png', '.jpg', '.jpeg', '.avif']);
const LIST_LIMIT = 200;

export async function runImageTool(name: ImageToolName, rawArguments: unknown, context: ImageToolContext): Promise<ImageToolOutcome> {
  switch (name) {
    case 'list_images':
      return listed(TOOL_ARGUMENTS.list_images.parse(rawArguments), context);
    case 'image_info':
      return inspected(TOOL_ARGUMENTS.image_info.parse(rawArguments), context);
    case 'make_variant':
      return variantMade(TOOL_ARGUMENTS.make_variant.parse(rawArguments), context);
    case 'upscale_image':
      return upscaled(TOOL_ARGUMENTS.upscale_image.parse(rawArguments), context);
    case 'compare_pictures':
      return picturesCompared(TOOL_ARGUMENTS.compare_pictures.parse(rawArguments), context);
    case 'replace_picture':
      return pictureReplaced(TOOL_ARGUMENTS.replace_picture.parse(rawArguments), context);
    case 'make_density_set':
      return densitySetMade(TOOL_ARGUMENTS.make_density_set.parse(rawArguments), context);
  }
}

export async function imagesIn(root: string, match?: string): Promise<readonly string[]> {
  const entries = await readdir(root, { withFileTypes: true, recursive: true });
  const matches = match === undefined ? () => true : globMatcher(match);
  return entries
    .filter((entry) => entry.isFile() && IMAGE_EXTENSIONS.has(extname(entry.name).toLowerCase()))
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))
    .filter(matches)
    .sort();
}

async function listed({ match }: ToolArguments<'list_images'>, { root }: ImageToolContext): Promise<ImageToolOutcome> {
  const files = await imagesIn(root, match);
  return { report: { total: files.length, files: files.slice(0, LIST_LIMIT) }, written: [] };
}

function globMatcher(pattern: string): (path: string) => boolean {
  const escaped = pattern.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'));
  const expression = new RegExp(`^${escaped.join('.*')}$`);
  return (path) => expression.test(path);
}

async function inspected({ file }: ToolArguments<'image_info'>, { root, run }: ImageToolContext): Promise<ImageToolOutcome> {
  const input = await existingFileInside(root, file);
  return { report: JSON.parse(await run(['info', input])), written: [] };
}

async function variantMade(given: ToolArguments<'make_variant'>, { root, run }: ImageToolContext): Promise<ImageToolOutcome> {
  const input = await existingFileInside(root, given.input);
  const output = await newWebpInside(root, given.output);
  const report = JSON.parse(await run(makeArguments(input, output, given)));
  return { report, written: [output] };
}

async function upscaled(given: ToolArguments<'upscale_image'>, { root, pictures }: ImageToolContext): Promise<ImageToolOutcome> {
  const input = await existingFileInside(root, given.input);
  const output = await newWebpInside(root, given.output);
  const report = JSON.parse(await pictures(['enlarge', input, output, '--min-width', String(given.minWidth), '--model', given.model]));
  return { report, written: [output] };
}

async function densitySetMade(given: ToolArguments<'make_density_set'>, { root, run }: ImageToolContext): Promise<ImageToolOutcome> {
  const input = await existingFileInside(root, given.input);
  const folder = dirname(relative(root, input));
  const stem = basename(input, extname(input));
  const targets = await Promise.all(
    DENSITIES.map(async (density) => ({
      width: widthAt(given.baseWidth, density),
      output: await newWebpInside(root, join(folder, `${stem}-${densitySuffix(density)}.webp`)),
    })),
  );
  await requireSourceWideEnough(given.input, await sourceWidthOf(run, input), targets.map((target) => target.width));
  const reports: unknown[] = [];
  for (const { width, output } of targets) {
    reports.push(JSON.parse(await run(makeArguments(input, output, { width, minSsim: given.minSsim }))));
  }
  return { report: reports, written: targets.map((target) => target.output) };
}

async function sourceWidthOf(run: ScriptRunner, input: string): Promise<number> {
  return z.object({ width: z.number() }).parse(JSON.parse(await run(['info', input]))).width;
}

async function requireSourceWideEnough(name: string, sourceWidth: number, widths: readonly number[]): Promise<void> {
  const widest = Math.max(...widths);
  if (sourceWidth < widest) {
    throw new ForbiddenImageToolError(
      `"${name}" is ${sourceWidth} px wide but the largest file of the set needs ${widest} px; nothing was written. ` +
        `Call upscale_image with minWidth ${widest} first, then make the set from the upscaled file.`,
    );
  }
}

function makeArguments(
  input: string,
  output: string,
  options: { readonly width: number; readonly minSsim: number; readonly aspect?: string | undefined; readonly gravity?: string },
): readonly string[] {
  const crop = options.aspect === undefined ? [] : ['--aspect', options.aspect, '--gravity', options.gravity ?? 'center'];
  return ['make', input, output, ...crop, '--width', String(options.width), '--format', 'webp', '--min-ssim', String(options.minSsim)];
}
