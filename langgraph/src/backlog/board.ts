import type { StoredEpic, StoredItem } from './backlog-archive.js';
import { conversationNameOf, conversationUrlOf, type Conversation } from './conversation.js';

export type CardState = 'open' | 'closed' | 'draft';

export interface IssueState {
  readonly state: 'open' | 'closed';
  readonly labels: readonly string[];
}

export type IssueStates = ReadonlyMap<string, IssueState>;

export type IssueConversations = ReadonlyMap<string, Conversation>;

export interface BoardConversation {
  readonly name: string;
  readonly id: string;
  readonly url: string;
}

const NO_CONVERSATION: BoardConversation = { name: '', id: '', url: '' };

export interface BoardCard {
  readonly key: string;
  readonly kind: StoredItem['kind'];
  readonly title: string;
  readonly size: StoredItem['size'];
  readonly url: string;
  readonly state: CardState;
  readonly stage: string;
  readonly conversation: BoardConversation;
  readonly tasks: readonly BoardCard[];
}

export interface BoardEpic {
  readonly id: string;
  readonly project: string;
  readonly updatedOn: string;
  readonly epic: BoardCard;
  readonly done: number;
  readonly total: number;
  readonly stories: readonly BoardCard[];
}

const DONE_STAGES = new Set(['pronta para commit', 'a verificar', 'à espera do commit']);
const STAGE_NAMES: Readonly<Record<string, string>> = {
  working: 'a trabalhar',
  building: 'a construir',
  'ready for commit': 'pronta para commit',
  verifying: 'a verificar',
  blocked: 'bloqueada',
  'awaiting commit': 'à espera do commit',
  'in progress': 'em curso',
};

export function boardOf(epics: readonly StoredEpic[], conversations: IssueConversations = new Map()): BoardEpic[] {
  return epics.flatMap((epic) => boardEpicOf(epic, conversations)).sort(openFirst);
}

function boardEpicOf(epic: StoredEpic, conversations: IssueConversations): BoardEpic[] {
  const head = epic.items.find((item) => item.kind === 'epic');
  if (head === undefined) {
    return [];
  }
  const cardOf = (item: StoredItem, inherited: BoardConversation = NO_CONVERSATION): BoardCard => {
    const conversation = conversationOf(item, conversations, inherited);
    return {
    key: item.key,
    kind: item.kind,
    title: item.title,
    size: item.size,
    url: item.issueUrl,
    state: stateOf(item),
    stage: stageOf(item),
    conversation,
    tasks: epic.items.filter((child) => child.parent === item.key && child.kind === 'task').map((child) => cardOf(child, conversation)),
    };
  };
  const stories = epic.items.filter((item) => item.parent === head.key).map((item) => cardOf(item));
  return [
    {
      id: epic.id,
      project: epic.project,
      updatedOn: epic.updatedOn,
      epic: { ...cardOf(head), tasks: [] },
      done: stories.filter((card) => card.state === 'closed' || DONE_STAGES.has(card.stage)).length,
      total: stories.length,
      stories,
    },
  ];
}

function conversationOf(item: StoredItem, conversations: IssueConversations, inherited: BoardConversation): BoardConversation {
  const kept = conversations.get(item.issueUrl);
  return kept === undefined ? inherited : { name: conversationNameOf(kept), id: kept.id, url: conversationUrlOf(kept) };
}

function stateOf(item: StoredItem): CardState {
  return item.issueUrl === '' ? 'draft' : item.workState;
}

function stageOf(item: StoredItem): string {
  return item.workState === 'closed' ? '' : (STAGE_NAMES[item.stage] ?? '');
}

function openFirst(first: BoardEpic, second: BoardEpic): number {
  const closedFirst = Number(first.epic.state === 'closed') - Number(second.epic.state === 'closed');
  return closedFirst !== 0 ? closedFirst : second.updatedOn.localeCompare(first.updatedOn);
}
