import type { Database } from '../store/database.js';
import { stageKeyOf, type IssueStage } from './issue-stage.js';

export interface BacklogProgress {
  shows(issue: string, epic: string, stage: IssueStage): Promise<void>;
  closes(issue: string, stage: IssueStage): Promise<void>;
  closesEpic(epic: string): Promise<boolean>;
  reconcile?(issue: string, workState: 'open' | 'closed', stage: IssueStage): Promise<boolean>;
}

export class EpicStateLockedError extends Error {
  constructor(issue: string) {
    super(`${issue} is an epic: its state changes only through confirm_epic_commit.`);
    this.name = 'EpicStateLockedError';
  }
}

export const NOT_TRACKING_PROGRESS: BacklogProgress = {
  shows: async () => undefined,
  closes: async () => undefined,
  closesEpic: async () => true,
  reconcile: async () => true,
};

const SHOW = `
  update backlog_items set stage = $2, work_state = 'open', updated_at = now()
  where issue_url = $1 or (kind = 'task' and work_state = 'open' and (epic_id, parent_key) in (
    select epic_id, key from backlog_items where issue_url = $1))`;
const SHOW_EPIC = "update backlog_items set stage = 'working', updated_at = now() where issue_url = $1 and work_state = 'open'";

const CLOSE_STORY = `
  update backlog_items set work_state = 'closed', stage = $2, updated_at = now()
  where (issue_url = $1 and kind <> 'epic')
    or (kind = 'task' and (epic_id, parent_key) in (
      select epic_id, key from backlog_items where issue_url = $1 and kind <> 'epic'))`;

const CLOSE_EPIC_WHEN_COMPLETE = `
  update backlog_items head set work_state = 'closed', stage = '', updated_at = now()
  where head.kind = 'epic' and head.issue_url = $1
    and not exists (
      select 1 from backlog_items child
      where child.epic_id = head.epic_id and child.kind in ('story', 'task') and child.work_state = 'open')`;

const NOT_YET_DONE = `select issue_url from backlog_items where issue_url = any($1::text[]) and not (work_state = 'closed' and stage = '')`;

const READ_ITEM = `select kind, work_state from backlog_items where issue_url = $1 limit 1`;

export class PostgresDoneLedger {
  constructor(private readonly database: Database) {}

  async notYetDone(issues: readonly string[]): Promise<ReadonlySet<string>> {
    const rows = await this.database.rows<{ readonly issue_url: string }>(NOT_YET_DONE, [issues]);
    return new Set(rows.map((row) => row.issue_url));
  }
}

export class PostgresBacklogProgress implements BacklogProgress {
  constructor(private readonly database: Database) {}

  async shows(issue: string, epic: string, stage: IssueStage): Promise<void> {
    if (issue === '') {
      return;
    }
    if (stage === 'implemented' || stage === 'ready-for-commit' || stage === 'done') {
      await this.closes(issue, stage);
      return;
    }
    const epicUpdate = epic === '' || stage === 'stopped' ? [] : [{ text: SHOW_EPIC, values: [epic] }];
    await this.database.inOneTransaction([{ text: SHOW, values: [issue, stageKeyOf(stage)] }, ...epicUpdate]);
  }

  async closes(issue: string, stage: IssueStage): Promise<void> {
    if (issue === '') {
      return;
    }
    await this.database.inOneTransaction([{ text: CLOSE_STORY, values: [issue, stageKeyOf(stage)] }]);
  }

  async closesEpic(epic: string): Promise<boolean> {
    if (epic === '') {
      return false;
    }
    await this.database.inOneTransaction([{ text: CLOSE_EPIC_WHEN_COMPLETE, values: [epic] }]);
    const rows = await this.database.rows<{ readonly work_state: string }>(READ_ITEM, [epic]);
    return rows[0]?.work_state === 'closed';
  }

  async reconcile(issue: string, workState: 'open' | 'closed', stage: IssueStage): Promise<boolean> {
    const before = await this.database.rows<{ readonly kind: string }>(READ_ITEM, [issue]);
    if (before[0]?.kind === 'epic') {
      throw new EpicStateLockedError(issue);
    }
    if (workState === 'closed') {
      await this.closes(issue, stage);
    } else {
      await this.shows(issue, '', stage);
    }
    const rows = await this.database.rows<{ readonly work_state: string }>(READ_ITEM, [issue]);
    return rows[0]?.work_state === workState;
  }
}
