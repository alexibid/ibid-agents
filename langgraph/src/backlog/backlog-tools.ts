import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { BacklogArchive } from './backlog-archive.js';
import type { BacklogProgress } from './backlog-progress.js';
import type { IssueStage } from './issue-stage.js';

function answer(found: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(found) }] };
}

function refusal(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return { content: [{ type: 'text' as const, text: message }], isError: true };
}

export function registerBacklogTools(
  server: McpServer,
  archive: BacklogArchive,
  progress?: BacklogProgress,
  notify?: () => Promise<void>,
): void {
  server.registerTool(
    'read_backlog',
    {
      description:
        'Read the backlog the flow engine keeps: every epic with its stories and tasks, the exact title and body of each issue, its GitHub type and labels, and its link once published. Drafts wait for the user to approve them.',
      inputSchema: {
        project: z.string().default('').describe('Only the epics of this project. Empty reads every project.'),
        epicId: z.string().default('').describe('Only this epic. Empty reads every epic.'),
        includeClosed: z
          .boolean()
          .default(false)
          .describe('Include closed epics and items. Defaults to false to keep the payload compact.'),
        includeBody: z
          .boolean()
          .optional()
          .describe('Include full markdown body of each issue. Defaults to true when epicId is given, false when listing all epics.'),
      },
    },
    async ({ project, epicId, includeClosed, includeBody }) =>
      archive
        .epics(project)
        .then((epics) => (epicId === '' ? epics : epics.filter((epic) => epic.id === epicId)))
        .then((epics) => {
          const filtered =
            epicId !== '' || includeClosed
              ? epics
              : epics
                  .map((epic) => ({ ...epic, items: epic.items.filter((item) => item.workState !== 'closed') }))
                  .filter((epic) => epic.items.length > 0);
          const withBody = includeBody ?? epicId !== '';
          if (withBody) {
            return filtered;
          }
          return filtered.map((epic) => ({
            ...epic,
            items: epic.items.map(({ body: _body, ...rest }) => rest),
          }));
        })
        .then(answer, refusal),
  );

  if (progress !== undefined) {
    server.registerTool(
      'sync_backlog_state',
      {
        description:
          'Update and verify an issue state in the ibid-agents PostgreSQL backlog (backlog_items) and notify the app BEFORE editing or closing the issue on GitHub.',
        inputSchema: {
          issueUrl: z.string().url().describe('The GitHub issue URL'),
          workState: z.enum(['open', 'closed']).describe('Target work state in the database'),
          stage: z
            .enum(['building', 'implemented', 'verifying', 'blocked', 'ready-for-commit', 'stopped', 'done'])
            .default('implemented')
            .describe('Target stage in the database'),
        },
      },
      async ({ issueUrl, workState, stage }) =>
        (progress.reconcile ? progress.reconcile(issueUrl, workState, stage as IssueStage) : Promise.resolve(false))
          .then(async (verified) => {
            if (!verified) {
              throw new Error(`Database verification failed for ${issueUrl} (expected ${workState}). Do not update GitHub yet.`);
            }
            await notify?.();
            return { verified: true, issueUrl, workState, stage };
          })
          .then(answer, refusal),
    );
  }
}
