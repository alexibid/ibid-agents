import { copyFile, stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { existingFileInside, ForbiddenImageToolError, imagesRootOf, newFileInside, TOOL_ARGUMENTS } from './allow-list.js';
import type { ImageToolContext, ImageToolOutcome } from './tools.js';

type Arguments<Name extends 'compare_pictures' | 'replace_picture'> = ReturnType<(typeof TOOL_ARGUMENTS)[Name]['parse']>;

export async function picturesCompared(given: Arguments<'compare_pictures'>, context: ImageToolContext): Promise<ImageToolOutcome> {
  if (context.scratch === undefined) {
    throw new ForbiddenImageToolError('compare_pictures needs a scratch folder outside any git repository; none was given.');
  }
  const before = await existingFileInside(context.root, given.before);
  const after = await existingFileInside(context.root, given.after);
  const output = await newFileInside(await imagesRootOf(context.scratch), given.output, '.png');
  const report = JSON.parse(await context.pictures(['compare', before, after, output, '--focus', given.focus]));
  return { report, written: [output] };
}

export async function pictureReplaced(given: Arguments<'replace_picture'>, { root, run }: ImageToolContext): Promise<ImageToolOutcome> {
  const candidate = await existingFileInside(root, given.candidate);
  const target = await existingFileInside(root, given.target);
  if (extname(candidate).toLowerCase() !== extname(target).toLowerCase() || candidate === target) {
    throw new ForbiddenImageToolError('The candidate must be a different file with the same format as the picture it replaces.');
  }
  await copyFile(candidate, target);
  const bytes = (await stat(target)).size;
  return { report: { replaced: given.target, bytes, info: JSON.parse(await run(['info', target])) }, written: [target] };
}
