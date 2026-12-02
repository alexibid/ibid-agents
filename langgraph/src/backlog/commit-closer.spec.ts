import { describe, expect, it } from 'vitest';
import { CommitCloser, type FinishedStory } from './commit-closer.js';
import type { GithubSync, IssueSync } from './issue-sync.js';

const ISSUE = 'https://github.com/demo/site/issues/38';
const EPIC = 'https://github.com/demo/site/issues/36';
const COVER = 'apps/demo/src/cover.ts';
const UPDATED: GithubSync = { state: 'updated', on: '2026-11-24T10:00:00.000Z', detail: 'closed' };

class ClosingSync implements IssueSync {
  readonly closed: string[] = [];

  async show(): Promise<GithubSync> {
    return UPDATED;
  }

  async closeBuilt(): Promise<GithubSync> {
    return UPDATED;
  }

  async closeDone(origin: { readonly issue: string }): Promise<GithubSync> {
    this.closed.push(origin.issue);
    return UPDATED;
  }

  async closeAbandoned(): Promise<GithubSync> {
    return UPDATED;
  }

  async closeEpic(): Promise<GithubSync> {
    this.epicsClosed += 1;
    return UPDATED;
  }

  epicsClosed = 0;
}

const finished: FinishedStory = { storyId: 'demo-1', issue: ISSUE, epic: EPIC, files: [COVER] };

function closerWith(databaseState: 'waiting' | 'done', uncommitted: readonly string[], sync: ClosingSync): CommitCloser {
  return new CommitCloser({
    finishedStories: () => [finished],
    uncommittedFiles: async () => new Set(uncommitted),
    notYetDone: async () => new Set(databaseState === 'waiting' ? [ISSUE] : []),
    issues: sync,
  });
}

describe('CommitCloser', () => {
  it('should close the issue of a finished story once all its files are committed', async () => {
    const sync = new ClosingSync();

    const closed = await closerWith('waiting', [], sync).closeCommitted();

    expect(closed).toEqual(['demo-1']);
    expect(sync.closed).toEqual([ISSUE]);
  });

  it('should wait while a file of the story is still uncommitted', async () => {
    const sync = new ClosingSync();

    await closerWith('waiting', [COVER], sync).closeCommitted();

    expect(sync.closed).toEqual([]);
  });

  it('should leave a story the database already shows as done alone, whatever GitHub says', async () => {
    const sync = new ClosingSync();

    await closerWith('done', [], sync).closeCommitted();

    expect(sync.closed).toEqual([]);
  });

  it('should never close the epic: only confirm_epic_commit does', async () => {
    const sync = new ClosingSync();

    await closerWith('waiting', [], sync).closeCommitted();

    expect(sync.epicsClosed).toBe(0);
  });
});
