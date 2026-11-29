import { join } from 'node:path';

export interface CommitLine {
  readonly repository: string;
  readonly line: string;
}

const ROOT_REPOSITORY = '.';

export function handoverCommands(lines: readonly CommitLine[], workspaceRoot: string): string[] {
  return [...lines].sort(submodulesFirst).map((commitLine) => commandFor(commitLine, workspaceRoot));
}

function submodulesFirst(first: CommitLine, second: CommitLine): number {
  const rank = (commitLine: CommitLine): number => (commitLine.repository === ROOT_REPOSITORY ? 1 : 0);
  return rank(first) - rank(second) || first.repository.localeCompare(second.repository);
}

function commandFor({ repository, line }: CommitLine, workspaceRoot: string): string {
  const directory = repository === ROOT_REPOSITORY ? workspaceRoot : join(workspaceRoot, repository);
  return `cd ${quoted(directory)} && git add -A && git commit -m ${quoted(line)} && git push`;
}

function quoted(value: string): string {
  return `'${value.replaceAll("'", String.raw`'\''`)}'`;
}
