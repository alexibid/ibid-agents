import { describe, expect, it } from 'vitest';
import type { StoredEpic, StoredItem } from './backlog-archive.js';
import { EpicProgressReader, EpicUnreadableError, progressFrom } from './epic-progress.js';
import { epicProgressText } from '../local/status-formatter.js';

const EPIC_URL = 'https://github.com/demo/site/issues/36';

const item = (fields: Pick<StoredItem, 'key' | 'kind' | 'issueUrl'> & Partial<Pick<StoredItem, 'workState' | 'stage'>>): StoredItem => ({
  title: fields.key,
  body: '',
  size: 'M',
  repository: 'demo/site',
  parent: '',
  issueType: 'Feature',
  labels: [],
  state: 'published',
  workState: 'open',
  stage: '',
  ...fields,
});

const epicOf = (items: readonly StoredItem[]): StoredEpic => ({
  id: 'book',
  project: 'site',
  title: 'Book',
  runId: 'run',
  updatedOn: '2026-12-01T10:00:00Z',
  items,
});

const head = item({ key: 'Epic', kind: 'epic', issueUrl: EPIC_URL });
const story = (key: string, workState: 'open' | 'closed', stage: string) =>
  item({ key, kind: 'story', issueUrl: `https://github.com/demo/site/issues/${key}`, workState, stage });

describe('progressFrom', () => {
  it('should count every implemented story and keep the epic open until it is closed in the database', () => {
    const everyStoryBuilt = epicOf([head, story('1', 'closed', 'implemented'), story('2', 'closed', 'ready for commit')]);

    expect(progressFrom(EPIC_URL, everyStoryBuilt)).toEqual({
      url: EPIC_URL,
      title: 'Epic',
      implemented: 2,
      committed: 0,
      total: 2,
      state: 'open',
    });
  });

  it('should separate committed stories from implemented ones and ignore abandoned stories', () => {
    const mixed = epicOf([head, story('1', 'closed', ''), story('2', 'closed', 'implemented'), story('3', 'closed', 'stopped'), story('4', 'open', 'working')]);

    const progress = progressFrom(EPIC_URL, mixed);

    expect({ implemented: progress.implemented, committed: progress.committed, total: progress.total }).toEqual({
      implemented: 2,
      committed: 1,
      total: 3,
    });
  });

  it('should say the epic is closed only when its own row is closed', () => {
    const closed = epicOf([{ ...head, workState: 'closed' }, story('1', 'closed', '')]);

    expect(progressFrom(EPIC_URL, closed).state).toBe('closed');
  });
});

describe('epicProgressText', () => {
  it('should say the epic stays open after 18/18 stories are implemented', () => {
    const text = epicProgressText({ url: EPIC_URL, title: 'Book', implemented: 18, committed: 0, total: 18, state: 'open' });

    expect(text).toBe('18/18 stories implementadas, épico aberto até o commit ser confirmado');
  });

  it('should say the epic is closed once the database closed it', () => {
    const text = epicProgressText({ url: EPIC_URL, title: 'Book', implemented: 18, committed: 18, total: 18, state: 'closed' });

    expect(text).toBe('18/18 stories implementadas, épico fechado');
  });
});

describe('EpicProgressReader', () => {
  it('should read the progress from the database archive, never from GitHub', async () => {
    const reader = new EpicProgressReader({ epics: async () => [epicOf([head, story('1', 'closed', 'implemented')])] });

    await expect(reader.progressOf(EPIC_URL)).resolves.toMatchObject({ implemented: 1, total: 1, state: 'open' });
  });

  it('should say the epic is unreadable when the database does not know it', async () => {
    const reader = new EpicProgressReader({ epics: async () => [] });

    await expect(reader.progressOf(EPIC_URL)).rejects.toThrow(EpicUnreadableError);
  });

  it('should say the epic is unreadable when the database is down', async () => {
    const reader = new EpicProgressReader({ epics: async () => Promise.reject(new Error('offline')) });

    await expect(reader.progressOf(EPIC_URL)).rejects.toThrow(EpicUnreadableError);
  });
});
