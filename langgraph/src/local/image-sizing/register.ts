import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { AgentRunFlow } from '../../agent-runs/agent-run-flow.js';
import { imagesRootOf } from './allow-list.js';
import { BATCH_LIMIT, BatchJobSchema, runImageBatch, type ImageBatchReport } from './batch.js';
import { inspectImages } from './inspect.js';
import { runImageSizing, type ImageSizingDependencies, type ImageSizingReport } from './executor.js';

export class NotLocalImageStepError extends Error {
  constructor(runId: string) {
    super(`The run "${runId}" is not waiting on a step marked for the local image executor. Only such steps may use run_local_image_sizing.`);
    this.name = 'NotLocalImageStepError';
  }
}

export interface ImageSizingAttempt {
  readonly runId: string;
  readonly folder: string;
  readonly request: string;
  readonly scratch?: string | undefined;
}

export interface ImageBatchAttempt {
  readonly runId: string;
  readonly folder: string;
  readonly jobs: readonly unknown[];
}

async function localImageStepOf(flow: AgentRunFlow, runId: string): Promise<string> {
  const { next } = await flow.report(runId);
  if (next === 'nothing' || next.executor !== 'local-image') {
    throw new NotLocalImageStepError(runId);
  }
  return next.step;
}

export async function sizeImagesForRun(
  flow: AgentRunFlow,
  attempt: ImageSizingAttempt,
  dependencies: ImageSizingDependencies,
): Promise<ImageSizingReport> {
  const step = await localImageStepOf(flow, attempt.runId);
  const job = { request: attempt.request, folder: attempt.folder, step };
  return runImageSizing(attempt.scratch === undefined ? job : { ...job, scratch: attempt.scratch }, dependencies);
}

export async function batchImagesForRun(
  flow: AgentRunFlow,
  attempt: ImageBatchAttempt,
  dependencies: Pick<ImageSizingDependencies, 'run' | 'pictures'>,
): Promise<ImageBatchReport> {
  await localImageStepOf(flow, attempt.runId);
  const root = await imagesRootOf(attempt.folder);
  return runImageBatch(attempt.jobs, { root, run: dependencies.run, pictures: dependencies.pictures });
}

export function registerImageSizingTools(server: McpServer, flow: AgentRunFlow, dependencies: ImageSizingDependencies): void {
  server.registerTool(
    'run_local_image_sizing',
    {
      description:
        'Run an image-editor step (resize, compress, Upscayl enlargement, 1x, 1.75x, 2x and 3x density sets) on the local Qwen model with a fixed allow-list of image tools. It never creates images. Only for an agent-run step whose instruction carries executor "local-image". Fails with a clear error when the local model is disabled or unreachable; never fall back to Claude.',
      inputSchema: {
        runId: z.string().describe('The agent run waiting on the marked step'),
        folder: z.string().describe('Absolute path of the images folder; every file stays inside it'),
        request: z.string().describe('What to do, with explicit pixel widths and the output names wanted'),
        scratch: z.string().optional().describe('Absolute folder outside any git repository for comparison sheets; needed in the compare step only'),
      },
    },
    async (attempt) =>
      sizeImagesForRun(flow, attempt, dependencies).then(
        (report) => ({ content: [{ type: 'text' as const, text: JSON.stringify(report, null, 2) }] }),
        (error: unknown) => ({ content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }], isError: true }),
      ),
  );
  server.registerTool(
    'run_image_batch',
    {
      description:
        `Deterministic and local: resize and compress up to ${BATCH_LIMIT} files in one call, in parallel, with no model and no agent turns. Each job is one make_variant: the smallest WebP whose SSIM stays at or above minSsim, with the source proportions kept (no crop, never overwrites). Use it for every set whose widths are known, so the work needs no model turn per file. Only for an agent-run step whose instruction carries executor "local-image".`,
      inputSchema: {
        runId: z.string().describe('The agent run waiting on the marked step'),
        folder: z.string().describe('Absolute path of the images folder; every file stays inside it'),
        jobs: z.array(BatchJobSchema).min(1).max(BATCH_LIMIT).describe('input, output, width and optional minSsim of every file'),
      },
    },
    async (attempt) =>
      batchImagesForRun(flow, attempt, dependencies).then(
        (report) => ({ content: [{ type: 'text' as const, text: JSON.stringify(report, null, 2) }] }),
        (error: unknown) => ({ content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }], isError: true }),
      ),
  );
  server.registerTool(
    'inspect_images',
    {
      description:
        'Read-only: width, height, format and bytes of the images in an absolute folder (or of the listed files). Writes nothing and needs no run; used to verify what the image editor delivered.',
      inputSchema: {
        folder: z.string().describe('Absolute path of the images folder'),
        files: z.array(z.string()).optional().describe('Paths relative to the folder; all images when omitted'),
      },
    },
    async ({ folder, files }) =>
      inspectImages(folder, dependencies.run, files).then(
        (images) => ({ content: [{ type: 'text' as const, text: JSON.stringify(images, null, 2) }] }),
        (error: unknown) => ({ content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }], isError: true }),
      ),
  );
}
