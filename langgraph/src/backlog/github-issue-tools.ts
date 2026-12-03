import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Gh } from './issue-sync.js';

const run = promisify(execFile);
const GH_TIMEOUT_MS = 15_000;
const REPOSITORY_PATTERN = /^(?!-)[\w.-]+\/(?!-)[\w.-]+$/;

export const githubIssueInputSchema = z.object({
  action: z.enum(['list', 'view', 'edit', 'close', 'comment']),
  repository: z.string().regex(REPOSITORY_PATTERN, 'repository must be in owner/name format'),
  issueNumber: z.number().int().positive().optional(),
  state: z.enum(['open', 'closed', 'all']).default('open'),
  limit: z.number().int().min(1).max(200).default(100),
  reason: z.enum(['completed', 'not planned']).optional(),
  comment: z.string().optional(),
  title: z.string().optional(),
  body: z.string().optional(),
  addLabels: z.array(z.string().trim().min(1)).optional(),
  removeLabels: z.array(z.string().trim().min(1)).optional(),
});

export type GithubIssueInput = z.infer<typeof githubIssueInputSchema>;

function requireIssueNumber(issueNumber: number | undefined, action: string): number {
  if (issueNumber === undefined || !Number.isInteger(issueNumber) || issueNumber <= 0) {
    throw new Error(`issueNumber must be a positive integer for action "${action}".`);
  }
  return issueNumber;
}

function requireNonEmpty(value: string | undefined, field: string): string {
  if (value === undefined || value.trim() === '') {
    throw new Error(`${field} must be a non-empty string.`);
  }
  return value;
}

export function buildGithubIssueArgs(raw: GithubIssueInput): string[] {
  const input = githubIssueInputSchema.parse(raw);
  const { action, repository } = input;

  if (action === 'list') {
    return [
      'issue',
      'list',
      '-R',
      repository,
      '--state',
      input.state,
      '--limit',
      String(input.limit),
      '--json',
      'number,title,state,labels,url,updatedAt',
    ];
  }

  const issueNumber = requireIssueNumber(input.issueNumber, action);

  if (action === 'view') {
    return ['issue', 'view', String(issueNumber), '-R', repository, '--json', 'number,title,body,state,labels,url,comments'];
  }

  if (action === 'comment') {
    const body = requireNonEmpty(input.comment, 'comment');
    return ['issue', 'comment', String(issueNumber), '-R', repository, '--body', body];
  }

  if (action === 'close') {
    if (input.reason === undefined) {
      throw new Error('reason ("completed" or "not planned") is required for action "close".');
    }
    const args = ['issue', 'close', String(issueNumber), '-R', repository, '--reason', input.reason];
    if (input.comment !== undefined) {
      args.push('--comment', requireNonEmpty(input.comment, 'comment'));
    }
    return args;
  }

  const edits: string[] = [];
  if (input.title !== undefined) {
    edits.push('--title', requireNonEmpty(input.title, 'title'));
  }
  if (input.body !== undefined) {
    edits.push('--body', requireNonEmpty(input.body, 'body'));
  }
  if (input.addLabels !== undefined && input.addLabels.length > 0) {
    edits.push('--add-label', input.addLabels.join(','));
  }
  if (input.removeLabels !== undefined && input.removeLabels.length > 0) {
    edits.push('--remove-label', input.removeLabels.join(','));
  }
  if (edits.length === 0) {
    throw new Error('edit requires at least one of title, body, addLabels, or removeLabels.');
  }
  return ['issue', 'edit', String(issueNumber), '-R', repository, ...edits];
}

export async function executeGithubIssue(input: GithubIssueInput, gh: Gh = ghCli): Promise<string> {
  const args = buildGithubIssueArgs(input);
  return gh(args);
}

export function registerGithubIssueTools(server: McpServer, gh: Gh = ghCli): void {
  server.registerTool(
    'github_issue',
    {
      description:
        'List, view, edit, close, or comment on GitHub issues via the host gh CLI (with Keychain auth). Never supports deleting issues. Always call sync_backlog_state before editing or closing an issue state.',
      inputSchema: githubIssueInputSchema.shape,
    },
    async (input) =>
      executeGithubIssue(input, gh).then(
        (output) => ({ content: [{ type: 'text' as const, text: output }] }),
        (error: unknown) => ({
          content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }],
          isError: true,
        }),
      ),
  );
}

async function ghCli(args: readonly string[]): Promise<string> {
  const { stdout } = await run('gh', [...args], { timeout: GH_TIMEOUT_MS });
  return stdout;
}
