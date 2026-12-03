import { z } from 'zod';
import { ForbiddenImageToolError, TOOL_ARGUMENTS } from './allow-list.js';
import { runImageTool, type ImageToolContext } from './tools.js';

export const BATCH_LIMIT = 500;
const CONCURRENCY = 8;

export const BatchJobSchema = TOOL_ARGUMENTS.make_variant.omit({ aspect: true, gravity: true });

const VariantReportSchema = z.object({
  after: z.object({ width: z.number(), height: z.number() }),
  kb: z.number(),
  ssim: z.number().optional(),
  meetsFloor: z.boolean().optional(),
});

export interface ImageBatchEntry {
  readonly output: string;
  readonly ok: boolean;
  readonly result: unknown;
}

export interface ImageBatchReport {
  readonly total: number;
  readonly failed: number;
  readonly belowFloor: readonly string[];
  readonly written: readonly string[];
  readonly entries: readonly ImageBatchEntry[];
}

export async function runImageBatch(jobs: readonly unknown[], context: ImageToolContext): Promise<ImageBatchReport> {
  if (jobs.length === 0 || jobs.length > BATCH_LIMIT) {
    throw new ForbiddenImageToolError(`A batch needs between 1 and ${BATCH_LIMIT} jobs; this one has ${jobs.length}.`);
  }
  const entries: ImageBatchEntry[] = new Array<ImageBatchEntry>(jobs.length);
  const written: string[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let index = next++; index < jobs.length; index = next++) {
      entries[index] = await attempted(jobs[index], context, written);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, worker));
  return {
    total: entries.length,
    failed: entries.filter((entry) => !entry.ok).length,
    belowFloor: entries.filter(isBelowFloor).map((entry) => entry.output),
    written,
    entries,
  };
}

async function attempted(job: unknown, context: ImageToolContext, written: string[]): Promise<ImageBatchEntry> {
  const output = outputNameOf(job);
  try {
    const outcome = await runImageTool('make_variant', BatchJobSchema.parse(job), context);
    written.push(...outcome.written);
    return { output, ok: true, result: compact(outcome.report) };
  } catch (error) {
    return { output, ok: false, result: errorText(error) };
  }
}

function compact(report: unknown): unknown {
  const parsed = VariantReportSchema.safeParse(report);
  if (!parsed.success) return report;
  const { after, kb, ssim, meetsFloor } = parsed.data;
  return { width: after.width, height: after.height, kb, ssim, meetsFloor };
}

function isBelowFloor(entry: ImageBatchEntry): boolean {
  return entry.ok && z.object({ meetsFloor: z.literal(false) }).safeParse(entry.result).success;
}

function outputNameOf(job: unknown): string {
  const parsed = z.object({ output: z.string() }).safeParse(job);
  return parsed.success ? parsed.data.output : '(no output name)';
}

function errorText(error: unknown): string {
  if (error instanceof z.ZodError) {
    return `Invalid job: ${error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`).join('; ')}`;
  }
  return error instanceof Error ? error.message : String(error);
}
