import { describe, expect, it } from 'vitest';
import type { BacklogProgress } from './backlog-progress.js';
import type { ConversationLedger } from './conversation-ledger.js';
import type { GithubSync, IssueSync } from './issue-sync.js';
import { ObservedIssueSync } from './observed-issue-sync.js';

const NO_LEDGER: ConversationLedger = {
  keep: async () => undefined,
  all: async () => new Map(),
};

describe('ObservedIssueSync', () => {
  it('never calls GitHub when recording in the database fails', async () => {
    let githubCalled = false;
    const inner: IssueSync = {
      show: async () => {
        githubCalled = true;
        return { state: 'updated', on: '10:00', detail: '' };
      },
      closeBuilt: async () => {
        githubCalled = true;
        return { state: 'updated', on: '10:00', detail: '' };
      },
      closeDone: async () => {
        githubCalled = true;
        return { state: 'updated', on: '10:00', detail: '' };
      },
      closeAbandoned: async () => {
        githubCalled = true;
        return { state: 'updated', on: '10:00', detail: '' };
      },
      closeEpic: async () => {
        githubCalled = true;
        return { state: 'updated', on: '10:00', detail: '' };
      },
    };
    const failingProgress: BacklogProgress = {
      shows: async () => {
        throw new Error('DB down');
      },
      closes: async () => {
        throw new Error('DB down');
      },
      closesEpic: async () => {
        throw new Error('DB down');
      },
    };

    const sync = new ObservedIssueSync(inner, NO_LEDGER, async () => undefined, failingProgress);
    const result: GithubSync = await sync.closeBuilt(
      { issue: 'https://github.com/alexibid/ibid-website/issues/113', epic: '' },
      'implemented',
    );

    expect(result.state).toBe('failed');
    expect(result.detail).toContain('Database backlog update failed before GitHub sync');
    expect(githubCalled).toBe(false);
  });

  it('updates the database and notifies the monitor before calling GitHub', async () => {
    const order: string[] = [];
    const inner: IssueSync = {
      show: async () => ({ state: 'updated', on: '10:00', detail: '' }),
      closeBuilt: async () => {
        order.push('github');
        return { state: 'updated', on: '10:00', detail: '' };
      },
      closeDone: async () => ({ state: 'updated', on: '10:00', detail: '' }),
      closeAbandoned: async () => ({ state: 'updated', on: '10:00', detail: '' }),
      closeEpic: async () => ({ state: 'updated', on: '10:00', detail: '' }),
    };
    const progress: BacklogProgress = {
      shows: async () => undefined,
      closesEpic: async () => true,
      closes: async () => {
        order.push('db');
      },
    };

    const sync = new ObservedIssueSync(
      inner,
      NO_LEDGER,
      async () => {
        order.push('monitor');
      },
      progress,
    );
    const result = await sync.closeBuilt(
      { issue: 'https://github.com/alexibid/ibid-website/issues/113', epic: '' },
      'implemented',
    );

    expect(result.state).toBe('updated');
    expect(order).toEqual(['db', 'monitor', 'github', 'monitor']);
  });

  it('closes the backlog row of an abandoned story in the database before closing its issue', async () => {
    const calls: string[] = [];
    const sync = new ObservedIssueSync(
      recordingInner(calls),
      NO_LEDGER,
      async () => undefined,
      recordingProgress(calls),
    );

    await sync.closeAbandoned({ issue: ISSUE, epic: '' });

    expect(calls).toEqual(['db:closes:stopped', 'github:closeAbandoned']);
  });

  it('closes the epic on GitHub only when the database closed the epic row', async () => {
    const calls: string[] = [];
    const sync = new ObservedIssueSync(
      recordingInner(calls),
      NO_LEDGER,
      async () => undefined,
      recordingProgress(calls, { epicClosable: true }),
    );

    await sync.closeEpic(EPIC);

    expect(calls).toEqual(['db:closesEpic', 'github:closeEpic']);
  });

  it('leaves the epic open on GitHub when the database still has open stories', async () => {
    const calls: string[] = [];
    const sync = new ObservedIssueSync(
      recordingInner(calls),
      NO_LEDGER,
      async () => undefined,
      recordingProgress(calls, { epicClosable: false }),
    );

    const result = await sync.closeEpic(EPIC);

    expect(calls).toEqual(['db:closesEpic']);
    expect(result.detail).toContain('epic stays open');
  });
});

const ISSUE = 'https://github.com/alexibid/ibid-website/issues/113';
const EPIC = 'https://github.com/alexibid/ibid-website/issues/36';
const UPDATED: GithubSync = { state: 'updated', on: '10:00', detail: '' };

function recordingInner(calls: string[]): IssueSync {
  const github = (name: string) => async () => {
    calls.push(`github:${name}`);
    return UPDATED;
  };
  return {
    show: github('show'),
    closeBuilt: github('closeBuilt'),
    closeDone: github('closeDone'),
    closeAbandoned: github('closeAbandoned'),
    closeEpic: github('closeEpic'),
  };
}

function recordingProgress(calls: string[], options: { readonly epicClosable?: boolean } = {}): BacklogProgress {
  return {
    shows: async () => undefined,
    closes: async (_issue, stage) => {
      calls.push(`db:closes:${stage}`);
    },
    closesEpic: async () => {
      calls.push('db:closesEpic');
      return options.epicClosable ?? false;
    },
  };
}
