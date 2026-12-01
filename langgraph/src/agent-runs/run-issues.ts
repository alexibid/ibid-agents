import type { IssueStage } from '../backlog/issue-stage.js';
import type { GithubSync, IssueSync } from '../backlog/issue-sync.js';
import { NO_RUN_ORIGIN, type RunOrigin, type RunStatus } from './state.js';

export interface RunIssueTarget {
  readonly status: RunStatus;
  readonly origin: RunOrigin;
  readonly linkedIssues: readonly string[];
}

const STAGE_OF_STATUS: Readonly<Record<RunStatus, IssueStage>> = {
  working: 'building',
  'needs-user': 'blocked',
  finished: 'ready-for-commit',
  abandoned: 'stopped',
};

export class RunIssues {
  constructor(private readonly issues: IssueSync) {}

  async show({ status, origin, linkedIssues }: RunIssueTarget): Promise<GithubSync> {
    const stage = STAGE_OF_STATUS[status];
    const own = await this.#showOwn(origin, status, stage);
    const mentioned = await Promise.all(
      mentionedIn(origin, linkedIssues).map((issue) => this.issues.show({ ...NO_RUN_ORIGIN, issue, ...conversationOn(origin) }, stage)),
    );
    return worstOf([own, ...mentioned]);
  }

  #showOwn(origin: RunOrigin, status: RunStatus, stage: IssueStage): Promise<GithubSync> {
    return status === 'finished'
      ? this.issues.closeBuilt(origin, 'ready-for-commit')
      : this.issues.show(origin, stage);
  }
}

function conversationOn({ conversation }: RunOrigin) {
  return conversation === undefined ? {} : { conversation };
}

function mentionedIn(origin: RunOrigin, linkedIssues: readonly string[]): string[] {
  return linkedIssues.filter((issue) => issue !== origin.issue && issue !== origin.epic);
}

function worstOf(syncs: readonly GithubSync[]): GithubSync {
  const failed = syncs.find((sync) => sync.state === 'failed');
  const updated = syncs.find((sync) => sync.state === 'updated');
  return failed ?? updated ?? syncs[0] ?? { state: 'not linked', on: new Date().toISOString(), detail: 'the run has no GitHub issue' };
}
