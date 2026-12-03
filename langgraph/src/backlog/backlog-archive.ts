import type { Database, Row, Statement } from '../store/database.js';
import { issueTypeOf, labelsOf, type BacklogDraft, type IssueLink, type ItemKind, type Size } from './backlog.js';

export type ItemState = 'draft' | 'published';

export type WorkState = 'open' | 'closed';

export interface StoredItem {
  readonly key: string;
  readonly kind: ItemKind;
  readonly title: string;
  readonly body: string;
  readonly size: Size;
  readonly repository: string;
  readonly parent: string;
  readonly issueType: string;
  readonly labels: readonly string[];
  readonly issueUrl: string;
  readonly state: ItemState;
  readonly workState: WorkState;
  readonly stage: string;
}

export interface StoredEpic {
  readonly id: string;
  readonly project: string;
  readonly title: string;
  readonly runId: string;
  readonly updatedOn: string;
  readonly items: readonly StoredItem[];
}

export interface BacklogArchive {
  keepDraft(runId: string, draft: BacklogDraft): Promise<void>;
  publishDraft(epicId: string, epicIssue?: string): Promise<void>;
  recordPublished(epicId: string, links: readonly IssueLink[]): Promise<void>;
  epics(project: string): Promise<StoredEpic[]>;
}

interface ItemRow extends Row {
  readonly epic_id: string;
  readonly key: string;
  readonly kind: ItemKind;
  readonly project: string;
  readonly title: string;
  readonly body: string;
  readonly size: Size;
  readonly repository: string;
  readonly parent_key: string;
  readonly issue_url: string;
  readonly state: ItemState;
  readonly work_state: WorkState;
  readonly stage: string;
  readonly run_id: string;
  readonly updated_at: Date;
}

const DROP_LEFT_OUT = "delete from backlog_items where epic_id = $1 and state = 'draft' and not (key = any($2::text[]))";

const KEEP_ITEM = `
  insert into backlog_items (epic_id, key, position, kind, project, title, body, size, repository, parent_key, issue_url, state, run_id)
  values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'draft', $12)
  on conflict (epic_id, key) do update
    set position = excluded.position, kind = excluded.kind, project = excluded.project, title = excluded.title,
        body = excluded.body, size = excluded.size, repository = excluded.repository, parent_key = excluded.parent_key,
        issue_url = case when excluded.issue_url <> '' then excluded.issue_url else backlog_items.issue_url end,
        state = 'draft', run_id = excluded.run_id, updated_at = now()`;

const PUBLISH_DRAFT = `update backlog_items set state = 'published', updated_at = now() where epic_id = $1`;
const PUBLISH_ITEM = `update backlog_items set issue_url = $3, state = 'published', updated_at = now() where epic_id = $1 and key = $2`;

const EPICS = `
  select * from backlog_items
  where $1 = '' or project = $1
  order by max(updated_at) over (partition by epic_id) desc, epic_id, position`;

const EPIC_ID_FOR_ISSUE = `
  select epic_id from backlog_items
  where kind = 'epic' and issue_url = any($1::text[])
  limit 1`;

export class PostgresBacklogArchive implements BacklogArchive {
  constructor(private readonly database: Database) {}

  async keepDraft(runId: string, draft: BacklogDraft): Promise<void> {
    const epicIssue = draft.items.find((item) => item.kind === 'epic')?.issue ?? '';
    const epicId = epicIssue === '' ? draft.id : ((await this.epicIdForIssues([epicIssue])) ?? draft.id);
    const keys = draft.items.map((item) => item.key);
    const items: Statement[] = draft.items.map((item, position) => ({
      text: KEEP_ITEM,
      values: [
        epicId,
        item.key,
        position,
        item.kind,
        draft.project,
        item.title,
        item.body,
        item.size,
        item.repository,
        item.parent,
        item.issue,
        runId,
      ],
    }));
    return this.database.inOneTransaction([{ text: DROP_LEFT_OUT, values: [epicId, keys] }, ...items]);
  }

  async publishDraft(epicId: string, epicIssue = ''): Promise<void> {
    const targetId = epicIssue === '' ? epicId : ((await this.epicIdForIssues([epicIssue])) ?? epicId);
    return this.database.inOneTransaction([{ text: PUBLISH_DRAFT, values: [targetId] }]);
  }

  async recordPublished(epicId: string, links: readonly IssueLink[]): Promise<void> {
    if (links.length === 0) {
      return;
    }
    const urls = links.map((link) => link.url);
    const targetId = (await this.epicIdForIssues(urls)) ?? epicId;
    return this.database.inOneTransaction(links.map((link) => ({ text: PUBLISH_ITEM, values: [targetId, link.key, link.url] })));
  }

  async epics(project: string): Promise<StoredEpic[]> {
    const rows = await this.database.rows<ItemRow>(EPICS, [project]);
    return groupedByEpic(rows);
  }

  private async epicIdForIssues(urls: readonly string[]): Promise<string | undefined> {
    const rows = await this.database.rows<{ readonly epic_id: string }>(EPIC_ID_FOR_ISSUE, [urls]);
    return rows[0]?.epic_id;
  }
}

function groupedByEpic(rows: readonly ItemRow[]): StoredEpic[] {
  const epics = new Map<string, ItemRow[]>();
  for (const row of rows) {
    epics.set(row.epic_id, [...(epics.get(row.epic_id) ?? []), row]);
  }
  return [...epics.entries()].map(([id, items]) => epicOf(id, items));
}

function epicOf(id: string, rows: readonly ItemRow[]): StoredEpic {
  const head = rows.find((row) => row.kind === 'epic') ?? rows[0];
  const latest = Math.max(...rows.map((row) => row.updated_at.getTime()));
  return {
    id,
    project: head?.project ?? '',
    title: head?.title ?? id,
    runId: head?.run_id ?? '',
    updatedOn: new Date(latest).toISOString(),
    items: rows.map(itemOf),
  };
}

function itemOf(row: ItemRow): StoredItem {
  return {
    key: row.key,
    kind: row.kind,
    title: row.title,
    body: row.body,
    size: row.size,
    repository: row.repository,
    parent: row.parent_key,
    issueType: issueTypeOf(row.kind),
    labels: labelsOf(row),
    issueUrl: row.issue_url,
    state: row.state,
    workState: row.work_state,
    stage: row.stage,
  };
}
