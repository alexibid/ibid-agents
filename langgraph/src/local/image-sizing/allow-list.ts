import { realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';

export class ForbiddenImageToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ForbiddenImageToolError';
  }
}

const OUTPUT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*\.(webp|png)$/;
const ASPECT = /^[1-9][0-9]?:[1-9][0-9]?$/;

const fileName = z.string().min(1).max(300);
const width = z.number().int().min(16).max(8192);
const minSsim = z.number().min(0.9).max(0.999).default(0.985);
const gravity = z.enum(['center', 'top', 'bottom', 'left', 'right']).default('center');
const aspect = z.string().regex(ASPECT).optional();
const focus = z.string().regex(/^(0(\.[0-9]+)?|1(\.0+)?),(0(\.[0-9]+)?|1(\.0+)?)$/).default('0.5,0.5');
const upscaleModel = z.enum(['upscayl-standard-4x', 'high-fidelity-4x', 'digital-art-4x']).default('upscayl-standard-4x');

export const TOOL_ARGUMENTS = {
  list_images: z.strictObject({ match: z.string().min(1).max(200).optional() }),
  image_info: z.strictObject({ file: fileName }),
  make_variant: z.strictObject({ input: fileName, output: fileName, width, minSsim, aspect, gravity }),
  upscale_image: z.strictObject({ input: fileName, output: fileName, minWidth: z.number().int().min(16).max(8192), model: upscaleModel }),
  compare_pictures: z.strictObject({ before: fileName, after: fileName, output: fileName, focus }),
  replace_picture: z.strictObject({ candidate: fileName, target: fileName }),
  make_density_set: z.strictObject({ input: fileName, baseWidth: z.number().int().min(16).max(2048), minSsim }),
} as const;

export type ImageToolName = keyof typeof TOOL_ARGUMENTS;

export const STEP_ONLY_TOOLS: Readonly<Partial<Record<ImageToolName, string>>> = { compare_pictures: 'compare', replace_picture: 'replace' };

export function isImageToolName(name: string): name is ImageToolName {
  return Object.hasOwn(TOOL_ARGUMENTS, name);
}

export async function imagesRootOf(folder: string): Promise<string> {
  if (!isAbsolute(folder)) {
    throw new ForbiddenImageToolError('The images folder must be an absolute path.');
  }
  const root = await realpath(folder).catch(() => {
    throw new ForbiddenImageToolError(`The images folder does not exist: ${folder}`);
  });
  if (!(await stat(root)).isDirectory()) {
    throw new ForbiddenImageToolError(`The images folder is not a folder: ${folder}`);
  }
  return root;
}

export async function pathInside(root: string, name: string): Promise<string> {
  if (name.includes('\0') || isAbsolute(name) || name.split(/[\\/]/).includes('..')) {
    throw new ForbiddenImageToolError(`"${name}" must be a relative path that stays inside the images folder.`);
  }
  const candidate = resolve(root, name);
  const parent = await realpath(dirname(candidate)).catch(() => {
    throw new ForbiddenImageToolError(`The folder of "${name}" does not exist inside the images folder.`);
  });
  const resolved = join(parent, basename(candidate));
  const existing = await realpath(resolved).catch(() => resolved);
  if (!isInside(root, existing) || !isInside(root, resolved)) {
    throw new ForbiddenImageToolError(`"${name}" leaves the images folder.`);
  }
  return resolved;
}

export async function existingFileInside(root: string, name: string): Promise<string> {
  const path = await pathInside(root, name);
  const found = await stat(path).catch(() => undefined);
  if (found === undefined || !found.isFile()) {
    throw new ForbiddenImageToolError(`"${name}" is not a file inside the images folder.`);
  }
  return path;
}

export async function newWebpInside(root: string, name: string): Promise<string> {
  return newFileInside(root, name, '.webp');
}

export async function newFileInside(root: string, name: string, extension: '.webp' | '.png'): Promise<string> {
  if (!OUTPUT_NAME.test(basename(name)) || !name.endsWith(extension)) {
    throw new ForbiddenImageToolError(`"${name}" must end in ${extension} and use only letters, digits, dot, dash and underscore.`);
  }
  const path = await pathInside(root, name);
  if ((await stat(path).catch(() => undefined)) !== undefined) {
    throw new ForbiddenImageToolError(`"${name}" already exists; no file is ever overwritten.`);
  }
  return path;
}

function isInside(root: string, path: string): boolean {
  const from = relative(root, path);
  return from !== '' && from.split(sep)[0] !== '..' && !isAbsolute(from);
}
