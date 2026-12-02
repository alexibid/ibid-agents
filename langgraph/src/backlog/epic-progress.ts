import type { BacklogArchive, StoredEpic, StoredItem } from './backlog-archive.js';

export interface EpicProgress {
  readonly url: string;
  readonly title: string;
  readonly implemented: number;
  readonly committed: number;
  readonly total: number;
  readonly state: 'open' | 'closed';
}

export class EpicUnreadableError extends Error {
  constructor(url: string) {
    super(`The epic ${url} is not in the backlog database.`);
    this.name = 'EpicUnreadableError';
  }
}

const BUILT_STAGES = new Set(['implemented', 'verifying', 'ready for commit']);

export function progressFrom(url: string, epic: StoredEpic): EpicProgress {
  const head = epic.items.find((item) => item.kind === 'epic' && item.issueUrl === url);
  if (head === undefined) {
    throw new EpicUnreadableError(url);
  }
  const stories = epic.items.filter((item) => item.kind === 'story' && item.stage !== 'stopped');
  return {
    url,
    title: head.title,
    implemented: stories.filter(isImplemented).length,
    committed: stories.filter(isCommitted).length,
    total: stories.length,
    state: head.workState,
  };
}

function isCommitted(story: StoredItem): boolean {
  return story.workState === 'closed' && story.stage === '';
}

function isImplemented(story: StoredItem): boolean {
  return isCommitted(story) || BUILT_STAGES.has(story.stage);
}

export class EpicProgressReader {
  constructor(private readonly archive: Pick<BacklogArchive, 'epics'>) {}

  async progressOf(url: string): Promise<EpicProgress> {
    const epics = await this.archive.epics('').catch(() => Promise.reject(new EpicUnreadableError(url)));
    const found = epics.find(({ items }) => items.some((item) => item.kind === 'epic' && item.issueUrl === url));
    if (found === undefined) {
      throw new EpicUnreadableError(url);
    }
    return progressFrom(url, found);
  }
}

export const UNREADABLE_EPICS: Pick<EpicProgressReader, 'progressOf'> = {
  progressOf: (url) => Promise.reject(new EpicUnreadableError(url)),
};
