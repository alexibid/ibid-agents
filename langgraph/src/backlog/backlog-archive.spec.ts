import { describe, expect, it } from 'vitest';
import { PostgresBacklogArchive } from './backlog-archive.js';
import type { BacklogDraft } from './backlog.js';
import type { Database, Row, Statement } from '../store/database.js';

const EPIC_URL = 'https://github.com/alexibid/ibid-website/issues/152';
const STORY_URL = 'https://github.com/alexibid/ibid-website/issues/153';

class FakeDatabase {
  readonly statements: Statement[] = [];
  existingEpicId: string | undefined;

  async rows<Shape extends Row>(): Promise<Shape[]> {
    return this.existingEpicId === undefined ? [] : ([{ epic_id: this.existingEpicId }] as unknown as Shape[]);
  }

  async inOneTransaction(statements: readonly Statement[]): Promise<void> {
    this.statements.push(...statements);
  }
}

const archiveOver = (database: FakeDatabase) => new PostgresBacklogArchive(database as unknown as Database);

const DRAFT: BacklogDraft = {
  id: 'maintenance-ibid-website',
  project: 'ibid-website',
  items: [
    {
      key: 'Epic',
      kind: 'epic',
      title: 'Maintenance of ibid-website',
      body: 'Keep the site healthy.',
      size: 'L',
      repository: 'alexibid/ibid-website',
      parent: '',
      issue: EPIC_URL,
    },
    {
      key: 'S1',
      kind: 'story',
      title: 'Keep ibid-website in step with its code',
      body: 'Story body.',
      size: 'M',
      repository: 'alexibid/ibid-website',
      parent: 'Epic',
      issue: STORY_URL,
    },
  ],
};

describe('PostgresBacklogArchive', () => {
  it('should reuse the existing epic_id when keeping a draft whose epic issue is already archived', async () => {
    const database = new FakeDatabase();
    database.existingEpicId = 'maintenance-of-ibid-website';

    await archiveOver(database).keepDraft('project-manager~89db34f7', DRAFT);

    expect(database.statements[0]?.values[0]).toBe('maintenance-of-ibid-website');
    expect(database.statements[1]?.values[0]).toBe('maintenance-of-ibid-website');
    expect(database.statements[2]?.values[0]).toBe('maintenance-of-ibid-website');
  });

  it('should use draft.id when no existing epic owns the issue URL', async () => {
    const database = new FakeDatabase();

    await archiveOver(database).keepDraft('project-manager~15533c39', DRAFT);

    expect(database.statements[0]?.values[0]).toBe('maintenance-ibid-website');
    expect(database.statements[1]?.values[0]).toBe('maintenance-ibid-website');
  });

  it('should reuse the existing epic_id when recording published links', async () => {
    const database = new FakeDatabase();
    database.existingEpicId = 'maintenance-of-ibid-website';

    await archiveOver(database).recordPublished('maintenance-ibid-website', [
      { key: 'Epic', url: EPIC_URL },
      { key: 'S1', url: STORY_URL },
    ]);

    expect(database.statements[0]?.values).toEqual(['maintenance-of-ibid-website', 'Epic', EPIC_URL]);
    expect(database.statements[1]?.values).toEqual(['maintenance-of-ibid-website', 'S1', STORY_URL]);
  });

  it('should publish a draft immediately by epic_id without requiring GitHub links', async () => {
    const database = new FakeDatabase();

    await archiveOver(database).publishDraft('ibid-content-publishing-app');

    expect(database.statements).toHaveLength(1);
    expect(database.statements[0]?.values).toEqual(['ibid-content-publishing-app']);
  });

  it('should skip database writes when recordPublished receives no links', async () => {
    const database = new FakeDatabase();

    await archiveOver(database).recordPublished('ibid-content-publishing-app', []);

    expect(database.statements).toEqual([]);
  });
});
