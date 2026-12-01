import type { Database } from '../store/database.js';
import { CONVERSATION_CLIENTS, type Conversation, type ConversationClient } from './conversation.js';

export interface ConversationLedger {
  keep(issues: readonly string[], conversation: Conversation): Promise<void>;
  all(): Promise<ReadonlyMap<string, Conversation>>;
}

export const NOT_KEEPING_CONVERSATIONS: ConversationLedger = {
  keep: async () => undefined,
  all: async () => new Map(),
};

type ConversationRow = {
  readonly issue_url: string;
  readonly client: string;
  readonly conversation_id: string;
};

const KEEP = `
  insert into issue_conversations (issue_url, client, conversation_id) values ($1, $2, $3)
  on conflict (issue_url) do update
    set client = excluded.client, conversation_id = excluded.conversation_id, updated_at = now()`;

export class PostgresConversationLedger implements ConversationLedger {
  constructor(private readonly database: Database) {}

  async keep(issues: readonly string[], { client, id }: Conversation): Promise<void> {
    const known = issues.filter((issue) => issue !== '');
    await this.database.inOneTransaction(known.map((issue) => ({ text: KEEP, values: [issue, client, id] })));
  }

  async all(): Promise<ReadonlyMap<string, Conversation>> {
    const rows = await this.database.rows<ConversationRow>('select issue_url, client, conversation_id from issue_conversations');
    return new Map(rows.flatMap((row) => (isClient(row.client) ? [[row.issue_url, { client: row.client, id: row.conversation_id }]] : [])));
  }
}

function isClient(value: string): value is ConversationClient {
  return CONVERSATION_CLIENTS.some((client) => client === value);
}
