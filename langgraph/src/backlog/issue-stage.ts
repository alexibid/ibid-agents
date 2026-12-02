import { conversationLineOf, type Conversation } from './conversation.js';
import type { StoryStatus } from '../flow/state.js';

export type IssueStage = 'building' | 'implemented' | 'verifying' | 'blocked' | 'ready-for-commit' | 'stopped' | 'done';

export type StoryPhase = 'building' | 'commit';

export interface StageLabel {
  readonly name: string;
  readonly color: string;
  readonly description: string;
}

export const STATUS_MARKER = '<!-- story-status -->';

export const WORKING_LABEL: StageLabel = {
  name: 'status: working',
  color: '1d76db',
  description: 'An agent is working on it; the status comment links the conversation',
};

const STAGE_LABELS: Readonly<Record<IssueStage, StageLabel | 'none'>> = {
  building: WORKING_LABEL,
  implemented: { name: 'status: implemented', color: '0e8a16', description: 'Implemented and built; waiting for tests and commit verification' },
  verifying: { name: 'status: verifying', color: 'fbca04', description: 'Tests, review and final checks are running' },
  blocked: { name: 'status: blocked', color: 'b60205', description: 'Waiting for a decision' },
  'ready-for-commit': { name: 'status: ready for commit', color: '0e8a16', description: 'Verified; ready for commit and push' },
  stopped: 'none',
  done: 'none',
};

const STAGE_KEYS: Readonly<Record<IssueStage, string>> = {
  building: 'working',
  implemented: 'implemented',
  verifying: 'verifying',
  blocked: 'blocked',
  'ready-for-commit': 'ready for commit',
  stopped: 'stopped',
  done: '',
};

const STAGE_TEXT: Readonly<Record<IssueStage, string>> = {
  building: 'Working: the change is being implemented.',
  implemented: 'Implemented: the change is implemented and built. Tests and verification run when commit is requested.',
  verifying: 'Verifying: tests, review and the final checks are running.',
  blocked: 'Blocked: a step failed three times and is waiting for a decision.',
  'ready-for-commit': 'Ready for commit: every check and test passed. Ready for commit and push.',
  stopped: 'Stopped: work on this story was stopped and the issue is closed as not planned.',
  done: 'Done: the change is committed.',
};

export const LEGACY_STATUS_LABEL_NAMES: readonly string[] = ['status: building', 'status: in progress', 'status: awaiting commit'];

export const ALL_STATUS_LABELS: readonly StageLabel[] = Object.values(STAGE_LABELS).flatMap((label) => (label === 'none' ? [] : [label]));

export function stageOf(status: StoryStatus, phase: StoryPhase): IssueStage {
  switch (status) {
    case 'planning':
      return 'building';
    case 'working':
      return phase === 'commit' ? 'verifying' : 'building';
    case 'implemented':
      return 'implemented';
    case 'needs-user':
      return 'blocked';
    case 'finished':
      return 'ready-for-commit';
    case 'abandoned':
      return 'stopped';
    default:
      return 'implemented';
  }
}

export function stageKeyOf(stage: IssueStage): string {
  return STAGE_KEYS[stage];
}

export function labelOf(stage: IssueStage): StageLabel | 'none' {
  return STAGE_LABELS[stage];
}

export function statusCommentOf(stage: IssueStage, on: Date, conversation?: Conversation): string {
  const where = conversation === undefined ? '' : `**Conversation:** ${conversationLineOf(conversation)}\n\n`;
  return `**Status:** ${STAGE_TEXT[stage]}\n\n${where}_Updated ${on.toISOString().slice(0, 16).replace('T', ' ')} UTC_\n\n${STATUS_MARKER}`;
}
