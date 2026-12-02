import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { BackgroundTestJob, BackgroundTestRunner } from './background-test-runner.js';

function text(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }] };
}

function refusal(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return { content: [{ type: 'text' as const, text: message }], isError: true };
}

export function withBackgroundTests<T extends Record<string, unknown>>(payload: T, runner?: BackgroundTestRunner): T & { readonly backgroundTests?: readonly BackgroundTestJob[] } {
  if (runner === undefined) {
    return payload;
  }
  const failed = runner.drainCompleted().filter((job) => job.status === 'failed');
  return failed.length === 0 ? payload : { ...payload, backgroundTests: failed };
}

export function registerBackgroundTestTools(server: McpServer, runner: BackgroundTestRunner): void {
  server.registerTool(
    'run_tests_background',
    {
      description:
        'Queue or incrementally reconcile tests in the background (with optional git worktree isolation and local LLM failure diagnosis) so the conversation can continue editing or writing tests without waiting.',
      inputSchema: {
        project: z.string().describe('The Nx project name'),
        command: z.string().describe('The test command to run, such as npx nx test <project>'),
        files: z.array(z.string()).default([]).describe('Workspace paths covered by this test run for collision detection and caching'),
        storyId: z.string().optional().describe('Optional story id associated with this run'),
        useWorktree: z.boolean().default(true).describe('Run inside an isolated temporary git worktree so the main workspace can be edited safely in parallel'),
      },
    },
    async (request) => runner.enqueue(request).then(text, refusal),
  );

  server.registerTool(
    'background_test_status',
    {
      description: 'Inspect running, queued, aborted, or finished background test jobs without blocking.',
      inputSchema: {
        jobId: z.string().optional(),
        project: z.string().optional(),
      },
    },
    async (filter) => Promise.resolve(runner.status(filter)).then(text, refusal),
  );
}
