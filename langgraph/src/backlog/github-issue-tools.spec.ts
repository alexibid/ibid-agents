import { describe, expect, it } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  buildGithubIssueArgs,
  executeGithubIssue,
  registerGithubIssueTools,
  type GithubIssueInput,
} from './github-issue-tools.js';

const base = (overrides: Partial<GithubIssueInput>): GithubIssueInput => ({
  action: 'list',
  repository: 'alexibid/ibid-website',
  state: 'open',
  limit: 100,
  ...overrides,
});

describe('buildGithubIssueArgs', () => {
  it('builds structured args for list and view', () => {
    expect(buildGithubIssueArgs(base({ action: 'list', state: 'open', limit: 50 }))).toEqual([
      'issue',
      'list',
      '-R',
      'alexibid/ibid-website',
      '--state',
      'open',
      '--limit',
      '50',
      '--json',
      'number,title,state,labels,url,updatedAt',
    ]);

    expect(buildGithubIssueArgs(base({ action: 'view', issueNumber: 201 }))).toEqual([
      'issue',
      'view',
      '201',
      '-R',
      'alexibid/ibid-website',
      '--json',
      'number,title,body,state,labels,url,comments',
    ]);
  });

  it('builds structured args for edit, close, and comment', () => {
    expect(
      buildGithubIssueArgs(
        base({
          action: 'edit',
          issueNumber: 12,
          addLabels: ['size: S', 'bug'],
          removeLabels: ['triage'],
        }),
      ),
    ).toEqual(['issue', 'edit', '12', '-R', 'alexibid/ibid-website', '--add-label', 'size: S,bug', '--remove-label', 'triage']);

    expect(
      buildGithubIssueArgs(
        base({
          action: 'close',
          issueNumber: 26,
          reason: 'completed',
          comment: 'Implemented in commit abc1234.',
        }),
      ),
    ).toEqual([
      'issue',
      'close',
      '26',
      '-R',
      'alexibid/ibid-website',
      '--reason',
      'completed',
      '--comment',
      'Implemented in commit abc1234.',
    ]);

    expect(buildGithubIssueArgs(base({ action: 'comment', issueNumber: 26, comment: 'Verified on main.' }))).toEqual([
      'issue',
      'comment',
      '26',
      '-R',
      'alexibid/ibid-website',
      '--body',
      'Verified on main.',
    ]);
  });

  it('rejects invalid repositories, missing issueNumber, missing close reason, empty strings, and delete', () => {
    expect(() => buildGithubIssueArgs(base({ repository: 'bad repo' }))).toThrow();
    expect(() => buildGithubIssueArgs(base({ repository: '-owner/repo' }))).toThrow();
    expect(() => buildGithubIssueArgs(base({ repository: 'owner/-repo' }))).toThrow();
    expect(() => buildGithubIssueArgs(base({ action: 'list', limit: 0 }))).toThrow();
    expect(() => buildGithubIssueArgs(base({ action: 'list', limit: 201 }))).toThrow();
    expect(() => buildGithubIssueArgs(base({ action: 'view' }))).toThrow('issueNumber must be a positive integer');
    expect(() => buildGithubIssueArgs(base({ action: 'view', issueNumber: 0 }))).toThrow();
    expect(() => buildGithubIssueArgs(base({ action: 'view', issueNumber: -3 }))).toThrow();
    expect(() => buildGithubIssueArgs(base({ action: 'close', issueNumber: 1 }))).toThrow('reason');
    expect(() => buildGithubIssueArgs(base({ action: 'close', issueNumber: 1, reason: 'completed', comment: '   ' }))).toThrow(
      'non-empty string',
    );
    expect(() => buildGithubIssueArgs(base({ action: 'comment', issueNumber: 1, comment: '' }))).toThrow('non-empty string');
    expect(() => buildGithubIssueArgs(base({ action: 'edit', issueNumber: 1 }))).toThrow('edit requires at least one');
    expect(() => buildGithubIssueArgs(base({ action: 'edit', issueNumber: 1, addLabels: ['   '] }))).toThrow();
    expect(() => buildGithubIssueArgs(base({ action: 'delete' as GithubIssueInput['action'] }))).toThrow();
  });
});

describe('executeGithubIssue', () => {
  it('invokes the injected gh runner with structured args and returns its output', async () => {
    const calls: string[][] = [];
    const output = await executeGithubIssue(base({ action: 'close', issueNumber: 201, reason: 'not planned' }), async (args) => {
      calls.push([...args]);
      return 'Closed #201';
    });

    expect(output).toBe('Closed #201');
    expect(calls).toEqual([['issue', 'close', '201', '-R', 'alexibid/ibid-website', '--reason', 'not planned']]);
  });
});

describe('registerGithubIssueTools', () => {
  it('registers github_issue and returns text content on success and isError on failure', async () => {
    type Handler = (input: GithubIssueInput) => Promise<{ content: { type: string; text: string }[]; isError?: boolean }>;
    const registered = new Map<string, Handler>();
    const fakeServer = {
      registerTool(name: string, _config: unknown, handler: Handler) {
        registered.set(name, handler);
      },
    } as unknown as McpServer;

    registerGithubIssueTools(fakeServer, async (args) => {
      if (args.includes('999')) {
        throw new Error('issue not found');
      }
      return '[{"number":1}]';
    });

    const handler = registered.get('github_issue');
    expect(handler).toBeDefined();

    const ok = await handler!(base({ action: 'list' }));
    expect(ok).toEqual({ content: [{ type: 'text', text: '[{"number":1}]' }] });

    const err = await handler!(base({ action: 'view', issueNumber: 999 }));
    expect(err).toEqual({ content: [{ type: 'text', text: 'issue not found' }], isError: true });
  });
});
