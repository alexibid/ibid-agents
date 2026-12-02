import type { Database } from '../store/database.js';
import { stageKeyOf, type IssueStage } from './issue-stage.js';

export interface BacklogProgress {
  shows(issue: string, epic: string, stage: IssueStage): Promise<void>;
  closes(issue: string, stage: IssueStage): Promise<void>;
}

export const NOT_TRACKING_PROGRESS: BacklogProgress = { shows: async () => undefined, closes: async () => undefined };

const SHOW = `
  update backlog_items set stage = $2, work_state = 'open', updated_at = now()
  where issue_url = $1 or (kind = 'task' and work_state = 'open' and (epic_id, parent_key) in (
    select epic_id, key from backlog_items where issue_url = $1))`;
const SHOW_EPIC = "update backlog_items set stage = 'working', updated_at = now() where issue_url = $1 and work_state = 'open'";

const CLOSE_STORY = `
  update backlog_items set work_state = 'closed', stage = $2, updated_at = now()
  where (issue_url = $1 and (kind <> 'epic' or not exists (
    select 1 from backlog_items story
    where story.epic_id = backlog_items.epic_id and story.kind = 'story' and story.work_state = 'open')))
    or (kind = 'task' and (epic_id, parent_key) in (
      select epic_id, key from backlog_items where issue_url = $1))`;

const CLOSE_EPIC_WHEN_COMPLETE = `
  update backlog_items head set work_state = 'closed', stage = '', updated_at = now()
  where head.kind = 'epic' and head.work_state = 'open'
    and head.epic_id in (select epic_id from backlog_items where issue_url = $1)
    and not exists (
      select 1 from backlog_items story
      where story.epic_id = head.epic_id and story.kind = 'story' and story.work_state = 'open')`;

export class PostgresBacklogProgress implements BacklogProgress {
  constructor(private readonly database: Database) {}

  async shows(issue: string, epic: string, stage: IssueStage): Promise<void> {
    if (stage === 'implemented' || stage === 'ready-for-commit' || stage === 'done') {
      await this.closes(issue, stage);
      return;
    }
    const epicUpdate = epic === '' || stage === 'stopped' ? [] : [{ text: SHOW_EPIC, values: [epic] }];
    await this.database.inOneTransaction([{ text: SHOW, values: [issue, stageKeyOf(stage)] }, ...epicUpdate]);
  }

  async closes(issue: string, stage: IssueStage): Promise<void> {
    await this.database.inOneTransaction([
      { text: CLOSE_STORY, values: [issue, stageKeyOf(stage)] },
      { text: CLOSE_EPIC_WHEN_COMPLETE, values: [issue] },
    ]);
  }
}
