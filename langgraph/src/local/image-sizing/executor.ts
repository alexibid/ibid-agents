import { z } from 'zod';
import type { LocalLlmClient } from '../local-llm.js';
import { imagesRootOf, isImageToolName, STEP_ONLY_TOOLS, TOOL_ARGUMENTS } from './allow-list.js';
import type { ScriptRunner } from './script-runner.js';
import { runImageTool, type ImageToolContext } from './tools.js';

export interface ImageSizingDependencies {
  readonly llm: LocalLlmClient;
  readonly run: ScriptRunner;
  readonly pictures: ScriptRunner;
  readonly maxTurns?: number;
}

export interface ImageSizingReport {
  readonly summary: string;
  readonly turns: number;
  readonly written: readonly string[];
  readonly calls: readonly ImageCall[];
}

export interface ImageCall {
  readonly tool: string;
  readonly arguments: unknown;
  readonly outcome: unknown;
}

export class ImageSizingUnavailableError extends Error {
  constructor(reason: string, written: readonly string[]) {
    super(
      `Local image sizing is unavailable: ${reason} Files written before it stopped: ${written.length === 0 ? 'none' : written.join(', ')}. ` +
        'Do not do this work with Claude: tell the user, who can enable the local model (LOCAL_LLM_ENABLED=1) and start it, then try again.',
    );
    this.name = 'ImageSizingUnavailableError';
  }
}

export class ImageSizingTurnCapError extends Error {
  constructor(turns: number, written: readonly string[]) {
    super(
      `The local model did not finish within ${turns} turns. Files written: ${written.length === 0 ? 'none' : written.join(', ')}. ` +
        'Tell the user; do not finish the work with Claude.',
    );
    this.name = 'ImageSizingTurnCapError';
  }
}

const DEFAULT_MAX_TURNS = 12;
const OUTCOME_LIMIT = 1500;
const REPEAT_ERROR = 'This exact call was already made and its result is in the calls above. Use that result, make a different call, or call finish with the summary.';

const ActionSchema = z.object({
  tool: z.string(),
  arguments: z.record(z.string(), z.unknown()).default({}),
  summary: z.string().default(''),
});

const SYSTEM_PROMPT = [
  'You edit the size of existing web images by choosing one tool call per turn. You never create or draw an image and never write file contents yourself.',
  'Paths are relative to the images folder. Output files are new .webp files; nothing is overwritten.',
  'Tools (arguments as JSON):',
  '- list_images: {"match": "<glob, * is any text>" (optional)} returns {total, files}. The folder is large and only the first files are shown: always pass match to find files, for example "papikapi-feature-mobile*.webp". Never guess a file name.',
  '- image_info: {"file": "<path>"} returns width, height, format and bytes.',
  '- make_variant: {"input": "<path>", "output": "<name>.webp", "width": <pixels>, "minSsim": 0.9-0.999 (optional, default 0.985)} writes one resized WebP, the smallest that keeps its SSIM score at or above minSsim; the report has width, kb, ssim and meetsFloor.',
  '- upscale_image: {"input": "<path>", "output": "<name>.webp", "minWidth": <pixels>, "model": "upscayl-standard-4x" (optional)} enlarges a source narrower than minWidth with Upscayl, keeping the ratio. Slow; use only when make_density_set reports the source is too small.',
  '- make_density_set: {"input": "<path>", "baseWidth": <pixels>, "minSsim": 0.9-0.999 (optional, default 0.985)} writes <name>-1x.webp, <name>-1-75x.webp, <name>-2x.webp and <name>-3x.webp at 1x, 1.75x, 2x and 3x of baseWidth. There is no 4x. It fails, writing nothing, when the source is narrower than the 3x width.',
  '- compare_pictures: {"before": "<path>", "after": "<path>", "output": "<name>.png", "focus": "0.5,0.5"} draws the before and after comparison into the scratch folder. Only in the compare step.',
  '- replace_picture: {"candidate": "<path>", "target": "<path>"} copies an approved candidate over a picture of the same format. Only in the replace step, after the user approved.',
  '- finish: {} with "summary" set, when the request is done.',
  'When the request only asks for information, call finish as soon as every wanted file has been inspected, and quote only numbers the tools returned.',
  'Reply with JSON {"tool": "<name>", "arguments": {...}, "summary": ""}. Say in the summary every file whose meetsFloor is false. Use only the tools above and only the numbers the request gives.',
].join('\n');

export interface ImageSizingJob {
  readonly request: string;
  readonly folder: string;
  readonly step: string;
  readonly scratch?: string;
}

export async function runImageSizing({ request, folder, step, scratch }: ImageSizingJob, dependencies: ImageSizingDependencies): Promise<ImageSizingReport> {
  const root = await imagesRootOf(folder);
  const maxTurns = dependencies.maxTurns ?? DEFAULT_MAX_TURNS;
  const calls: ImageCall[] = [];
  const written: string[] = [];
  for (let turn = 1; turn <= maxTurns; turn += 1) {
    const decision = await dependencies.llm.invokeStructured(ActionSchema, SYSTEM_PROMPT, promptOf(request, calls));
    if (!decision.ok) {
      throw new ImageSizingUnavailableError(decision.error, written);
    }
    if (decision.data.tool === 'finish') {
      return { summary: decision.data.summary, turns: turn, written, calls };
    }
    const outcome = isRepeat(calls, decision.data) ? { report: { error: REPEAT_ERROR }, written: [] } : await attempted(decision.data.tool, decision.data.arguments, { root, run: dependencies.run, pictures: dependencies.pictures, ...(scratch === undefined ? {} : { scratch }) }, step);
    written.push(...outcome.written);
    calls.push({ tool: decision.data.tool, arguments: decision.data.arguments, outcome: outcome.report });
  }
  throw new ImageSizingTurnCapError(maxTurns, written);
}

function isRepeat(calls: readonly ImageCall[], { tool, arguments: given }: z.infer<typeof ActionSchema>): boolean {
  return calls.some((call) => call.tool === tool && JSON.stringify(call.arguments) === JSON.stringify(given));
}

async function attempted(tool: string, rawArguments: unknown, context: ImageToolContext, step: string) {
  if (!isImageToolName(tool)) {
    return { report: { error: `Unknown tool "${tool}". Allowed: ${[...Object.keys(TOOL_ARGUMENTS), 'finish'].join(', ')}.` }, written: [] };
  }
  const onlyOn = isImageToolName(tool) ? STEP_ONLY_TOOLS[tool] : undefined;
  if (onlyOn !== undefined && onlyOn !== step) {
    return { report: { error: `${tool} may only be used in the step "${onlyOn}", not in "${step}".` }, written: [] };
  }
  try {
    return await runImageTool(tool, rawArguments, context);
  } catch (error) {
    return { report: { error: errorText(error) }, written: [] };
  }
}

function errorText(error: unknown): string {
  if (error instanceof z.ZodError) {
    return `Invalid arguments: ${error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`).join('; ')}`;
  }
  return error instanceof Error ? error.message : String(error);
}

function promptOf(request: string, calls: readonly ImageCall[]): string {
  const history = calls.map((call, index) => `${index + 1}. ${call.tool} ${JSON.stringify(call.arguments)} -> ${JSON.stringify(call.outcome).slice(0, OUTCOME_LIMIT)}`);
  return [`Request: ${request}`, history.length === 0 ? 'No tool called yet.' : `Calls so far:\n${history.join('\n')}`].join('\n');
}
