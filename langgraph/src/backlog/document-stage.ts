import type { StoryOrigin } from '../flow/state.js';
import type { IssueStage } from './issue-stage.js';
import type { GithubSync, IssueSync } from './issue-sync.js';

export function documentStage(issues: IssueSync, origin: StoryOrigin, stage: IssueStage): Promise<GithubSync> {
  if (stage === 'stopped') {
    return issues.closeAbandoned(origin);
  }
  return stage === 'implemented' || stage === 'ready-for-commit' ? issues.closeBuilt(origin, stage) : issues.show(origin, stage);
}
