import { describe, expect, it } from 'vitest';
import { EpicStateLockedError, PostgresBacklogProgress } from './backlog-progress.js';
import type { Database, Row, Statement } from '../store/database.js';

const STORY = 'https://github.com/demo/site/issues/113';
const EPIC = 'https://github.com/demo/site/issues/36';

class FakeDatabase {
  readonly statements: Statement[] = [];
  kind = 'story';
  workState = 'open';

  async rows<Shape extends Row>(): Promise<Shape[]> {
    return [{ kind: this.kind, work_state: this.workState } as unknown as Shape];
  }

  async inOneTransaction(statements: readonly Statement[]): Promise<void> {
    this.statements.push(...statements);
  }
}

const progressOver = (database: FakeDatabase) => new PostgresBacklogProgress(database as unknown as Database);

describe('PostgresBacklogProgress', () => {
  it('should never touch the database for a story with no issue', async () => {
    const database = new FakeDatabase();

    await progressOver(database).closes('', 'stopped');
    await progressOver(database).shows('', '', 'building');

    expect(database.statements).toEqual([]);
  });

  it('should keep the abandoned stage so an abandoned story is not counted as committed', async () => {
    const database = new FakeDatabase();

    await progressOver(database).closes(STORY, 'stopped');

    expect(database.statements[0]?.values).toEqual([STORY, 'stopped']);
  });

  it('should close a story without any statement that can close its epic', async () => {
    const database = new FakeDatabase();

    await progressOver(database).closes(STORY, 'done');

    expect(database.statements).toHaveLength(1);
    expect(database.statements[0]?.text).toContain("kind <> 'epic'");
  });

  it('should close the epic row only through closesEpic, and report whether it closed', async () => {
    const database = new FakeDatabase();
    database.workState = 'closed';

    const closed = await progressOver(database).closesEpic(EPIC);

    expect(closed).toBe(true);
    expect(database.statements[0]?.text).toContain("child.work_state = 'open'");
  });

  it('should refuse to change an epic through reconcile', async () => {
    const database = new FakeDatabase();
    database.kind = 'epic';

    await expect(progressOver(database).reconcile(EPIC, 'closed', 'done')).rejects.toThrow(EpicStateLockedError);
    expect(database.statements).toEqual([]);
  });
});
