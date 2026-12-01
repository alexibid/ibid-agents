import { z } from 'zod';

export const CONVERSATION_CLIENTS = ['claude', 'antigravity'] as const;

export type ConversationClient = (typeof CONVERSATION_CLIENTS)[number];

export interface Conversation {
  readonly client: ConversationClient;
  readonly id: string;
}

export const conversationFields = {
  client: z.enum(CONVERSATION_CLIENTS).default('claude').describe('The app this conversation runs in'),
  conversationId: z
    .string()
    .default('')
    .describe('Id of this conversation: the Claude session id (local_… or cloud), or the folder name under ~/.gemini/antigravity/brain/'),
};

const CLIENT_NAMES: Readonly<Record<ConversationClient, string>> = {
  claude: 'Claude',
  antigravity: 'Antigravity',
};

const LOCAL_CLAUDE_SESSION = 'local_';

export function conversationOf(client: ConversationClient, conversationId: string): Conversation | undefined {
  return conversationId === '' ? undefined : { client, id: conversationId };
}

export function conversationLineOf({ client, id }: Conversation): string {
  const name = `${CLIENT_NAMES[client]} · \`${id}\``;
  const opensOnTheWeb = client === 'claude' && !id.startsWith(LOCAL_CLAUDE_SESSION);
  return opensOnTheWeb ? `[${name}](https://claude.ai/code/${encodeURIComponent(id)})` : name;
}
