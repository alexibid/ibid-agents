import type { IssueSync } from './issue-sync.js';

export interface FinishedStory {
  readonly storyId: string;
  readonly issue: string;
  readonly epic: string;
  readonly files: readonly string[];
}

export interface CommitCloserParts {
  readonly finishedStories: () => readonly FinishedStory[];
  readonly uncommittedFiles: () => Promise<ReadonlySet<string>>;
  readonly notYetDone: (issues: readonly string[]) => Promise<ReadonlySet<string>>;
  readonly issues: IssueSync;
}

export class CommitCloser {
  constructor(private readonly parts: CommitCloserParts) {}

  async closeCommitted(): Promise<string[]> {
    const linked = this.parts.finishedStories().filter(({ issue, files }) => issue !== '' && files.length > 0);
    if (linked.length === 0) {
      return [];
    }
    const waiting = await this.parts.notYetDone(linked.map(({ issue }) => issue));
    const uncommitted = await this.parts.uncommittedFiles();
    const committed = linked.filter(
      ({ issue, files }) => waiting.has(issue) && files.every((file) => !uncommitted.has(file)),
    );
    for (const story of committed) {
      await this.parts.issues.closeDone({ issue: story.issue, epic: story.epic });
    }
    return committed.map(({ storyId }) => storyId);
  }
}
