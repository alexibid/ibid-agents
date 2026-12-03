import { describe, expect, it } from 'vitest';
import { STATUS_MARKER } from './issue-stage.js';
import { GithubIssueSync, type Gh } from './issue-sync.js';

const origin = { issue: 'https://github.com/demo/site/issues/38', epic: 'https://github.com/demo/site/issues/36' };
const ON = new Date('2026-11-23T10:40:00Z');

class FakeGh {
  readonly calls: string[][] = [];
  labels: string[] = [];
  epicLabels: string[] = [];
  comments: object[] = [];
  subIssues: object[] = [];
  epicSummary = { total: 4, completed: 1 };
  failWith = '';

  readonly gh: Gh = async (args) => {
    if (this.failWith !== '') {
      throw new Error(this.failWith);
    }
    this.calls.push([...args]);
    const path = args[0] === 'api' ? (args.at(-1) ?? '') : '';
    if (path.endsWith('/comments?per_page=100')) {
      return JSON.stringify(this.comments);
    }
    if (path.endsWith('/sub_issues?per_page=100')) {
      return JSON.stringify(this.subIssues);
    }
    if (path.endsWith('/issues/36') || path.endsWith('/issues/1')) {
      return JSON.stringify({ labels: this.epicLabels.map((name) => ({ name })), sub_issues_summary: this.epicSummary });
    }
    if (path.endsWith('/issues/38') || /\/issues\/\d+$/.test(path)) {
      return JSON.stringify({ labels: this.labels.map((name) => ({ name })) });
    }
    return '';
  };

  edits(): string[][] {
    return this.calls.filter((call) => call[0] === 'issue');
  }
}

const syncOver = (fake: FakeGh) => new GithubIssueSync(fake.gh, () => ON);

describe('GithubIssueSync.show', () => {
  it('should move the story label to the new stage and mark the epic as in progress', async () => {
    const fake = new FakeGh();
    fake.labels = ['user-story', 'status: building'];

    const synced = await syncOver(fake).show(origin, 'implemented');

    expect(synced).toEqual({
      state: 'updated',
      on: ON.toISOString(),
      detail: 'issue #38 shows "implemented"; repaired GitHub drift on #38 (removed status: building)',
    });
    expect(fake.edits()).toContainEqual([
      'issue', 'edit', '38', '-R', 'demo/site', '--add-label', 'status: implemented', '--remove-label', 'status: building',
    ]);
    expect(fake.edits()).toContainEqual(['issue', 'edit', '36', '-R', 'demo/site', '--add-label', 'status: working']);
  });

  it('should leave only one status label on the epic, replacing the stale implemented one', async () => {
    const fake = new FakeGh();
    fake.epicLabels = ['epic', 'status: working', 'status: implemented'];

    await syncOver(fake).show(origin, 'building');

    expect(fake.edits()).toContainEqual(['issue', 'edit', '36', '-R', 'demo/site', '--remove-label', 'status: implemented']);
  });

  it('should report the labels it repaired on GitHub in the detail', async () => {
    const fake = new FakeGh();
    fake.labels = ['status: building'];

    const synced = await syncOver(fake).show(origin, 'implemented');

    expect(synced.detail).toContain('repaired GitHub drift on #38 (removed status: building)');
  });

  it('should edit the one status comment instead of adding another', async () => {
    const fake = new FakeGh();
    fake.comments = [{ id: 7, body: `old status\n${STATUS_MARKER}` }];

    await syncOver(fake).show(origin, 'verifying');

    const patch = fake.calls.find((call) => call.includes('PATCH'));
    expect(patch?.slice(0, 4)).toEqual(['api', '-X', 'PATCH', 'repos/demo/site/issues/comments/7']);
    expect(fake.edits().some((call) => call[1] === 'comment')).toBe(false);
  });

  it('should say the update failed, and why, when GitHub cannot be reached', async () => {
    const fake = new FakeGh();
    fake.failWith = 'gh: not logged in';

    const synced = await syncOver(fake).show(origin, 'building');

    expect(synced).toEqual({ state: 'failed', on: ON.toISOString(), detail: 'gh: not logged in' });
  });

  it('should touch nothing when the story has no issue', async () => {
    const fake = new FakeGh();

    const synced = await syncOver(fake).show({ issue: '', epic: '' }, 'building');

    expect(synced.state).toBe('not linked');
    expect(fake.calls).toEqual([]);
  });

  it('should label cross-repository sub-issues using each sub-issue own repository', async () => {
    const fake = new FakeGh();
    const contentOrigin = {
      issue: 'https://github.com/alexibid/ibid-content/issues/26',
      epic: 'https://github.com/alexibid/ibid-content/issues/1',
    };
    fake.subIssues = [
      {
        number: 201,
        state: 'open',
        html_url: 'https://github.com/alexibid/ibid-website/issues/201',
      },
    ];

    const synced = await syncOver(fake).show(contentOrigin, 'building');

    expect(synced.state).toBe('updated');
    expect(fake.edits()).toContainEqual(['issue', 'edit', '201', '-R', 'alexibid/ibid-website', '--add-label', 'status: working']);
    expect(fake.edits()).not.toContainEqual(['issue', 'edit', '201', '-R', 'alexibid/ibid-content', '--add-label', 'status: working']);
  });
});

describe('GithubIssueSync.closeBuilt', () => {
  it('should close the story and its open sub-issues while keeping the epic open', async () => {
    const fake = new FakeGh();
    fake.labels = ['user-story', 'status: building'];
    fake.subIssues = [
      { number: 39, state: 'open' },
      { number: 40, state: 'closed' },
    ];
    fake.epicSummary = { total: 1, completed: 1 };

    const synced = await syncOver(fake).closeBuilt(origin, 'implemented');

    expect(synced.detail).toContain('issue #38 closed (implemented)');
    expect(fake.edits()).toContainEqual(['issue', 'close', '38', '-R', 'demo/site', '--reason', 'completed']);
    expect(fake.edits()).toContainEqual(['issue', 'close', '39', '-R', 'demo/site', '--reason', 'completed']);
    expect(fake.edits()).not.toContainEqual(['issue', 'close', '40', '-R', 'demo/site', '--reason', 'completed']);
    expect(fake.edits()).not.toContainEqual(['issue', 'close', '36', '-R', 'demo/site', '--reason', 'completed']);
    expect(fake.edits()).toContainEqual(['issue', 'edit', '36', '-R', 'demo/site', '--add-label', 'status: working']);
  });

  it('should clear a stale working label from the epic when it marks the epic as in progress', async () => {
    const fake = new FakeGh();
    fake.epicLabels = ['status: implemented', 'status: working'];

    await syncOver(fake).closeBuilt(origin, 'implemented');

    expect(fake.edits()).toContainEqual(['issue', 'edit', '36', '-R', 'demo/site', '--remove-label', 'status: implemented']);
  });

  it('should close and label cross-repository sub-issues using each sub-issue own repository', async () => {
    const fake = new FakeGh();
    const contentOrigin = {
      issue: 'https://github.com/alexibid/ibid-content/issues/26',
      epic: 'https://github.com/alexibid/ibid-content/issues/1',
    };
    fake.subIssues = [
      {
        number: 201,
        state: 'open',
        html_url: 'https://github.com/alexibid/ibid-website/issues/201',
      },
    ];

    const synced = await syncOver(fake).closeBuilt(contentOrigin, 'implemented');

    expect(synced.state).toBe('updated');
    expect(fake.edits()).toContainEqual(['issue', 'close', '26', '-R', 'alexibid/ibid-content', '--reason', 'completed']);
    expect(fake.edits()).toContainEqual(['issue', 'close', '201', '-R', 'alexibid/ibid-website', '--reason', 'completed']);
    expect(fake.edits()).not.toContainEqual(['issue', 'close', '201', '-R', 'alexibid/ibid-content', '--reason', 'completed']);
  });
});

describe('GithubIssueSync.closeDone', () => {
  it('should close the story and leave the epic open while other sub-issues remain', async () => {
    const fake = new FakeGh();

    const synced = await syncOver(fake).closeDone(origin);

    expect(synced.detail).toBe('issue #38 closed');
    expect(fake.edits()).toContainEqual(['issue', 'close', '38', '-R', 'demo/site', '--reason', 'completed']);
  });

  it('should never close the epic by itself, even when GitHub says every sub-issue is closed', async () => {
    const fake = new FakeGh();
    fake.epicSummary = { total: 4, completed: 4 };

    const synced = await syncOver(fake).closeDone(origin);

    expect(synced.detail).toBe('issue #38 closed');
    expect(fake.edits()).not.toContainEqual(['issue', 'close', '36', '-R', 'demo/site', '--reason', 'completed']);
  });
});

describe('GithubIssueSync.closeAbandoned', () => {
  it('should close the issue as not planned and clear its status label', async () => {
    const fake = new FakeGh();
    fake.labels = ['status: working'];

    const synced = await syncOver(fake).closeAbandoned(origin);

    expect(synced.state).toBe('updated');
    expect(fake.edits()).toContainEqual(['issue', 'close', '38', '-R', 'demo/site', '--reason', 'not planned']);
    expect(fake.edits()).toContainEqual(['issue', 'edit', '38', '-R', 'demo/site', '--remove-label', 'status: working']);
  });
});

describe('GithubIssueSync.closeEpic', () => {
  it('should close the epic and leave it with no status label', async () => {
    const fake = new FakeGh();
    fake.epicLabels = ['status: working', 'status: implemented'];

    const synced = await syncOver(fake).closeEpic(origin.epic);

    expect(synced.detail).toBe('epic #36 closed after the commit was confirmed');
    expect(fake.edits()).toContainEqual(['issue', 'close', '36', '-R', 'demo/site', '--reason', 'completed']);
    expect(fake.edits()).toContainEqual(
      ['issue', 'edit', '36', '-R', 'demo/site', '--remove-label', 'status: working,status: implemented'],
    );
  });
});
