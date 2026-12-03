import { describe, expect, it } from 'vitest';
import type { StoredEpic, StoredItem } from './backlog-archive.js';
import { boardOf } from './board.js';

const REPO = 'demo/site';
const url = (number: number) => `https://github.com/${REPO}/issues/${number}`;

const item = (
  fields: Pick<StoredItem, 'key' | 'kind' | 'title' | 'parent' | 'issueUrl'> & Partial<Pick<StoredItem, 'state' | 'workState' | 'stage'>>,
): StoredItem => ({
  body: '',
  size: 'M',
  repository: REPO,
  issueType: 'Feature',
  labels: [],
  state: fields.issueUrl === '' ? 'draft' : 'published',
  workState: 'open',
  stage: '',
  ...fields,
});

const epicWith = (id: string, updatedOn: string, items: readonly StoredItem[]): StoredEpic => ({
  id,
  project: 'site',
  title: id,
  runId: 'run',
  updatedOn,
  items,
});

const bookMotion = epicWith('book-motion', '2026-11-23T10:00:00Z', [
  item({ key: 'Epic', kind: 'epic', title: 'Book reading experience', parent: '', issueUrl: url(50), stage: 'in progress' }),
  item({ key: 'S1', kind: 'story', title: 'Open the book smoothly', parent: 'Epic', issueUrl: url(51), workState: 'closed' }),
  item({ key: 'S2', kind: 'story', title: 'Close the book smoothly', parent: 'Epic', issueUrl: url(52), stage: 'implemented' }),
  item({ key: 'T1', kind: 'task', title: 'Cover overlay', parent: 'S1', issueUrl: url(53), workState: 'closed' }),
  item({ key: 'S3', kind: 'story', title: 'Draft idea', parent: 'Epic', issueUrl: '' }),
]);

describe('boardOf', () => {
  it('should show each story as open, closed or draft, with its stage in plain words and its tasks', () => {
    const [board] = boardOf([bookMotion]);

    expect(board?.stories.map(({ key, state, stage }) => ({ key, state, stage }))).toEqual([
      { key: 'S1', state: 'closed', stage: '' },
      { key: 'S2', state: 'open', stage: 'implementada' },
      { key: 'S3', state: 'draft', stage: '' },
    ]);
    expect(board?.stories[0]?.tasks.map(({ key, state }) => ({ key, state }))).toEqual([{ key: 'T1', state: 'closed' }]);
  });

  it('should count how many stories of the epic are done (closed or implemented)', () => {
    const [board] = boardOf([bookMotion]);

    expect({ done: board?.done, total: board?.total, stage: board?.epic.stage }).toEqual({ done: 2, total: 3, stage: 'em curso' });
  });

  it('should list open epics first, the most recent on top', () => {
    const older = epicWith('older', '2026-11-20T10:00:00Z', [item({ key: 'Epic', kind: 'epic', title: 'Older', parent: '', issueUrl: url(60) })]);
    const closed = epicWith('closed', '2026-11-24T10:00:00Z', [
      item({ key: 'Epic', kind: 'epic', title: 'Closed', parent: '', issueUrl: url(61), workState: 'closed' }),
    ]);

    expect(boardOf([older, closed, bookMotion]).map(({ id }) => id)).toEqual(['book-motion', 'older', 'closed']);
  });

  it('should show an approved item as open on the board even before GitHub links exist', () => {
    const approved = epicWith('approved', '2026-12-02T10:00:00Z', [
      item({ key: 'Epic', kind: 'epic', title: 'Approved', parent: '', issueUrl: '', state: 'published' }),
      item({ key: 'S1', kind: 'story', title: 'Story without link yet', parent: 'Epic', issueUrl: '', state: 'published' }),
    ]);

    const [board] = boardOf([approved]);

    expect(board?.epic.state).toBe('open');
    expect(board?.stories[0]?.state).toBe('open');
  });
});
