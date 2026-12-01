import type { StoryOrigin } from '../flow/state.js';
import type { Database } from '../store/database.js';
import { NOT_TRACKING_PROGRESS, PostgresBacklogProgress, type BacklogProgress } from './backlog-progress.js';
import type { ConversationLedger } from './conversation-ledger.js';
import { PostgresConversationLedger } from './conversation-ledger.js';
import { GithubIssueSync, type GithubSync, type IssueSync } from './issue-sync.js';
import type { IssueStage } from './issue-stage.js';

export type MonitorNotice = () => Promise<void>;

const MONITOR_PORT = process.env['IBID_MONITOR_PORT'] ?? '4710';
const NOTICE_TIMEOUT_MS = 2000;

export async function tellMonitorSomethingChanged(): Promise<void> {
  await fetch(`http://127.0.0.1:${MONITOR_PORT}/api/changed`, {
    method: 'POST',
    signal: AbortSignal.timeout(NOTICE_TIMEOUT_MS),
  }).catch(() => undefined);
}

export function observedGithubSync(database: Database): IssueSync {
  return new ObservedIssueSync(
    new GithubIssueSync(),
    new PostgresConversationLedger(database),
    tellMonitorSomethingChanged,
    new PostgresBacklogProgress(database),
  );
}

export class ObservedIssueSync implements IssueSync {
  constructor(
    private readonly inner: IssueSync,
    private readonly ledger: ConversationLedger,
    private readonly notice: MonitorNotice,
    private readonly progress: BacklogProgress = NOT_TRACKING_PROGRESS,
  ) {}

  show(origin: StoryOrigin, stage: IssueStage): Promise<GithubSync> {
    const record = () => this.progress.shows(origin.issue, origin.epic, stage);
    return this.#observed(origin, record, () => this.inner.show(origin, stage));
  }

  closeBuilt(origin: StoryOrigin, stage: 'ready-for-commit' | 'awaiting-commit'): Promise<GithubSync> {
    const record = () => this.progress.closes(origin.issue, stage);
    return this.#observed(origin, record, () => this.inner.closeBuilt(origin, stage));
  }

  closeDone(origin: StoryOrigin): Promise<GithubSync> {
    const record = () => this.progress.closes(origin.issue, 'done');
    return this.#observed(origin, record, () => this.inner.closeDone(origin));
  }

  async #observed(origin: StoryOrigin, record: () => Promise<void>, sync: () => Promise<GithubSync>): Promise<GithubSync> {
    await this.#keepConversation(origin);
    await record().catch(() => undefined);
    await this.notice();
    const synced = await sync();
    await this.notice();
    return synced;
  }

  async #keepConversation({ issue, epic, conversation }: StoryOrigin): Promise<void> {
    if (conversation !== undefined) {
      await this.ledger.keep([issue, epic], conversation).catch(() => undefined);
    }
  }
}
