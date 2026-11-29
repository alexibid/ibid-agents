import { describe, expect, it } from 'vitest';
import { handoverCommands } from './handover-commands.js';

const workspaceRoot = '/work/ibid-workspace';

describe('handoverCommands', () => {
  it('should give one command per repository that stages all its uncommitted changes', () => {
    const commands = handoverCommands(
      [{ repository: 'apps/papikapi', line: 'fix(papikapi): filter the diary by date' }],
      workspaceRoot,
    );

    expect(commands).toEqual([
      "cd '/work/ibid-workspace/apps/papikapi' && git add -A && git commit -m 'fix(papikapi): filter the diary by date' && git push",
    ]);
  });

  it('should put the submodules first and the workspace root last', () => {
    const commands = handoverCommands(
      [
        { repository: '.', line: 'chore(workspace): bump ibid-ui and papikapi submodules' },
        { repository: 'libs/ibid-ui', line: 'fix(ibid-ui): add the date chip' },
        { repository: 'apps/papikapi', line: 'fix(papikapi): filter the diary by date' },
      ],
      workspaceRoot,
    );

    expect(commands.map((command) => command.split(' && ')[0])).toEqual([
      "cd '/work/ibid-workspace/apps/papikapi'",
      "cd '/work/ibid-workspace/libs/ibid-ui'",
      "cd '/work/ibid-workspace'",
    ]);
    expect(commands[2]).toBe(
      "cd '/work/ibid-workspace' && git add -A && git commit -m 'chore(workspace): bump ibid-ui and papikapi submodules' && git push",
    );
  });

  it('should never stage files one by one nor leave earlier uncommitted work out', () => {
    const commands = handoverCommands([{ repository: '.', line: 'fix(tools): correct the runner' }], workspaceRoot);

    expect(commands).toHaveLength(1);
    expect(commands[0]).not.toContain('git add --');
    expect(commands[0]).not.toContain('Co-Authored-By');
    expect(commands[0]?.endsWith(' && git push')).toBe(true);
  });

  it('should quote a commit line that contains a quote', () => {
    const commands = handoverCommands([{ repository: '.', line: "fix(tools): keep the user's port" }], workspaceRoot);

    expect(commands[0]).toContain(String.raw`git commit -m 'fix(tools): keep the user'\''s port'`);
  });

  it('should commit a repository outside the workspace in its own folder', () => {
    const commands = handoverCommands(
      [
        { repository: '.', line: 'chore(workspace): bump ibid-ui submodule' },
        { repository: '../ibid-agents', line: 'fix(ibid-agents): scope figures to papikapi' },
      ],
      workspaceRoot,
    );

    expect(commands).toEqual([
      "cd '/work/ibid-agents' && git add -A && git commit -m 'fix(ibid-agents): scope figures to papikapi' && git push",
      "cd '/work/ibid-workspace' && git add -A && git commit -m 'chore(workspace): bump ibid-ui submodule' && git push",
    ]);
  });
});
