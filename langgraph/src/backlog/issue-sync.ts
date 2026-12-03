import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { StoryOrigin } from '../flow/state.js';
import { isObject, numberIn, textIn } from '../usage/json-reading.js';
import type { Conversation } from './conversation.js';
import {
  ALL_STATUS_LABELS,
  WORKING_LABEL,
  LEGACY_STATUS_LABEL_NAMES,
  STATUS_MARKER,
  labelOf,
  statusCommentOf,
  type IssueStage,
  type StageLabel,
} from './issue-stage.js';

export type Gh = (args: readonly string[]) => Promise<string>;

export interface GithubSync {
  readonly state: 'updated' | 'failed' | 'not linked' | 'not checked';
  readonly on: string;
  readonly detail: string;
}

export interface IssueSync {
  show(origin: StoryOrigin, stage: IssueStage): Promise<GithubSync>;
  closeBuilt(origin: StoryOrigin, stage: 'implemented' | 'ready-for-commit'): Promise<GithubSync>;
  closeDone(origin: StoryOrigin): Promise<GithubSync>;
  closeAbandoned(origin: StoryOrigin): Promise<GithubSync>;
  closeEpic(epic: string): Promise<GithubSync>;
}

interface IssueAddress {
  readonly repository: string;
  readonly number: string;
}

const run = promisify(execFile);
const GH_TIMEOUT_MS = 15000;
const ISSUE_URL = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)\/?$/;

const API_ISSUE_URL = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/?$/;
const API_REPO_URL = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/?$/;

export const NOT_SYNCING: IssueSync = {
  show: async () => notLinked(),
  closeBuilt: async () => notLinked(),
  closeDone: async () => notLinked(),
  closeAbandoned: async () => notLinked(),
  closeEpic: async () => notLinked(),
};

export class GithubIssueSync implements IssueSync {
  private readonly preparedRepositories = new Set<string>();

  constructor(
    private readonly gh: Gh = ghCli,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async show(origin: StoryOrigin, stage: IssueStage): Promise<GithubSync> {
    if (addressOf(origin.issue) === undefined) {
      const epic = addressOf(origin.epic);
      if (epic === undefined || stage === 'stopped') {
        return notLinked();
      }
      try {
        await this.labelEpicWorking(epic);
        return { state: 'updated', on: this.now().toISOString(), detail: `epic #${epic.number} shows "working"` };
      } catch (error) {
        return { state: 'failed', on: this.now().toISOString(), detail: error instanceof Error ? error.message : String(error) };
      }
    }
    return this.synced(origin, async (story) => {
      const repaired = await this.labelStage(story, stage);
      await this.writeStatusComment(story, stage, origin.conversation);
      if (stage === 'building') {
        await this.labelOpenSubIssues(story);
      }
      const epic = addressOf(origin.epic);
      if (epic !== undefined && stage !== 'stopped') {
        await this.labelEpicWorking(epic);
      }
      return `issue #${story.number} shows "${stage}"${repaired}`;
    });
  }

  async closeBuilt(origin: StoryOrigin, stage: 'implemented' | 'ready-for-commit'): Promise<GithubSync> {
    return this.synced(origin, async (story) => {
      const repaired = await this.labelStage(story, stage);
      await this.writeStatusComment(story, stage, origin.conversation);
      await this.gh(['issue', 'close', story.number, '-R', story.repository, '--reason', 'completed']);
      await this.closeSubIssues(story);
      const epic = addressOf(origin.epic);
      if (epic !== undefined) {
        await this.labelEpicWorking(epic);
      }
      return `issue #${story.number} closed (${stage})${repaired}`;
    });
  }

  async closeDone(origin: StoryOrigin): Promise<GithubSync> {
    return this.synced(origin, async (story) => {
      const repaired = await this.labelStage(story, 'done');
      await this.writeStatusComment(story, 'done');
      await this.gh(['issue', 'close', story.number, '-R', story.repository, '--reason', 'completed']);
      await this.closeSubIssues(story);
      return `issue #${story.number} closed${repaired}`;
    });
  }

  async closeAbandoned(origin: StoryOrigin): Promise<GithubSync> {
    return this.synced(origin, async (story) => {
      const repaired = await this.labelStage(story, 'stopped');
      await this.writeStatusComment(story, 'stopped', origin.conversation);
      await this.gh(['issue', 'close', story.number, '-R', story.repository, '--reason', 'not planned']);
      return `issue #${story.number} closed as not planned (story abandoned)${repaired}`;
    });
  }

  async closeEpic(epic: string): Promise<GithubSync> {
    return this.synced({ issue: epic, epic: '' }, async (head) => {
      await this.labelStage(head, 'done');
      await this.writeStatusComment(head, 'done');
      await this.gh(['issue', 'close', head.number, '-R', head.repository, '--reason', 'completed']);
      return `epic #${head.number} closed after the commit was confirmed`;
    });
  }

  private async synced(origin: StoryOrigin, work: (story: IssueAddress) => Promise<string>): Promise<GithubSync> {
    const story = addressOf(origin.issue);
    if (story === undefined) {
      return notLinked();
    }
    try {
      return { state: 'updated', on: this.now().toISOString(), detail: await work(story) };
    } catch (error) {
      return { state: 'failed', on: this.now().toISOString(), detail: error instanceof Error ? error.message : String(error) };
    }
  }

  private async labelStage(issue: IssueAddress, stage: IssueStage): Promise<string> {
    await this.prepareLabels(issue.repository);
    const wanted = labelOf(stage);
    const current = labelsIn(JSON.parse(await this.gh(['api', apiPathOf(issue)])));
    const stale = [...ALL_STATUS_LABELS.map(({ name }) => name), ...LEGACY_STATUS_LABEL_NAMES].filter((name) => current.includes(name) && name !== nameOf(wanted));
    const edits = [
      ...(wanted !== 'none' && !current.includes(wanted.name) ? ['--add-label', wanted.name] : []),
      ...(stale.length > 0 ? ['--remove-label', stale.join(',')] : []),
    ];
    if (edits.length > 0) {
      await this.gh(['issue', 'edit', issue.number, '-R', issue.repository, ...edits]);
    }
    return stale.length === 0 ? '' : `; repaired GitHub drift on #${issue.number} (removed ${stale.join(', ')})`;
  }

  private async labelEpicWorking(epic: IssueAddress): Promise<void> {
    await this.labelStage(epic, 'building');
  }

  private async writeStatusComment(issue: IssueAddress, stage: IssueStage, conversation?: Conversation): Promise<void> {
    const body = statusCommentOf(stage, this.now(), conversation);
    const comments: unknown = JSON.parse(await this.gh(['api', `${apiPathOf(issue)}/comments?per_page=100`]));
    const existing = (Array.isArray(comments) ? comments : []).find(
      (comment: unknown) => isObject(comment) && textIn(comment, 'body').includes(STATUS_MARKER),
    );
    if (isObject(existing)) {
      const path = `repos/${issue.repository}/issues/comments/${numberIn(existing, 'id')}`;
      await this.gh(['api', '-X', 'PATCH', path, '-f', `body=${body}`]);
      return;
    }
    await this.gh(['issue', 'comment', issue.number, '-R', issue.repository, '--body', body]);
  }

  private async labelOpenSubIssues(story: IssueAddress): Promise<void> {
    for (const sub of await this.openSubIssues(story)) {
      await this.labelStage(sub, 'building');
    }
  }

  private async closeSubIssues(story: IssueAddress): Promise<void> {
    for (const sub of await this.openSubIssues(story)) {
      await this.gh(['issue', 'close', sub.number, '-R', sub.repository, '--reason', 'completed']);
    }
  }

  private async openSubIssues(story: IssueAddress): Promise<IssueAddress[]> {
    const raw = await this.gh(['api', `${apiPathOf(story)}/sub_issues?per_page=100`]);
    const items: unknown = raw.trim() === '' ? [] : JSON.parse(raw);
    return (Array.isArray(items) ? items : [])
      .filter((sub): sub is Record<string, unknown> => isObject(sub) && textIn(sub, 'state').toLowerCase() === 'open')
      .map((sub) => subIssueAddressOf(sub, story.repository))
      .filter((address): address is IssueAddress => address !== undefined);
  }

  private async prepareLabels(repository: string): Promise<void> {
    if (this.preparedRepositories.has(repository)) {
      return;
    }
    for (const label of [...ALL_STATUS_LABELS, WORKING_LABEL]) {
      await this.gh(['label', 'create', label.name, '-R', repository, '--color', label.color, '--description', label.description, '--force']);
    }
    this.preparedRepositories.add(repository);
  }
}

export function addressOf(url: string): IssueAddress | undefined {
  const match = ISSUE_URL.exec(url);
  return match?.[1] === undefined || match[2] === undefined ? undefined : { repository: match[1], number: match[2] };
}

function apiPathOf({ repository, number }: IssueAddress): string {
  return `repos/${repository}/issues/${number}`;
}

function labelsIn(issue: unknown): string[] {
  const labels = isObject(issue) ? issue['labels'] : [];
  return (Array.isArray(labels) ? labels : []).map((label: unknown) => (isObject(label) ? textIn(label, 'name') : ''));
}

function nameOf(label: StageLabel | 'none'): string {
  return label === 'none' ? '' : label.name;
}

function subIssueAddressOf(sub: Record<string, unknown>, fallbackRepository: string): IssueAddress | undefined {
  const fromHtml = addressOf(textIn(sub, 'html_url'));
  if (fromHtml !== undefined) {
    return fromHtml;
  }
  const fromApi = apiIssueAddressOf(textIn(sub, 'url'));
  if (fromApi !== undefined) {
    return fromApi;
  }
  const subNumber = numberIn(sub, 'number');
  if (subNumber <= 0) {
    return undefined;
  }
  const repoMatch = API_REPO_URL.exec(textIn(sub, 'repository_url'));
  return { repository: repoMatch?.[1] ?? fallbackRepository, number: String(subNumber) };
}

function apiIssueAddressOf(url: string): IssueAddress | undefined {
  const match = API_ISSUE_URL.exec(url);
  return match?.[1] === undefined || match[2] === undefined ? undefined : { repository: match[1], number: match[2] };
}

function notLinked(): GithubSync {
  return { state: 'not linked', on: new Date().toISOString(), detail: 'the story has no GitHub issue' };
}

async function ghCli(args: readonly string[]): Promise<string> {
  const { stdout } = await run('gh', [...args], { timeout: GH_TIMEOUT_MS });
  return stdout;
}
