import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { condenseTranscriptToNotes, extractTranscriptExcerpt } from '../local/condense-transcripts.js';
import type { LocalLlmClient } from '../local/local-llm.js';
import type { NoteArchive } from '../memory/note-archive.js';
import { HANDOFF_CLIENTS } from './handoff.js';
import type { HandoffArchive } from './handoff-archive.js';

const MAX_SUMMARY_CHARS = 1500;

const HandoffDraftSchema = z.object({
  summary: z.string().min(1),
  decisions: z.array(z.string()).default([]),
  nextAction: z.string().default(''),
  openQuestions: z.array(z.string()).default([]),
});

function answer(found: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(found) }] };
}

function refusal(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return { content: [{ type: 'text' as const, text: message }], isError: true };
}

export interface HandoffToolDependencies {
  readonly localLlm?: LocalLlmClient | undefined;
  readonly notes?: NoteArchive | undefined;
  readonly readTranscript?: (conversationId: string) => Promise<string>;
}

export function registerHandoffTools(
  server: McpServer,
  archive: HandoffArchive,
  dependencies: HandoffToolDependencies = {},
): void {
  const readTranscript = dependencies.readTranscript ?? readLocalTranscript;

  server.registerTool(
    'save_handoff',
    {
      description:
        'Save or update the active conversation baton so another interface (Claude Desktop, Claude Code, or Antigravity) can continue without re-explaining. When summary is omitted or conversationId is provided, the local LLM extracts and condenses summary, decisions, nextAction, and openQuestions and saves durable notes to PostgreSQL.',
      inputSchema: {
        workspace: z.string().describe('Workspace or project name, such as "ibid-workspace", "ibid-agents", or an Nx project'),
        client: z.enum(HANDOFF_CLIENTS).describe('The interface saving this baton'),
        topic: z.string().describe('Short title for the active conversation thread'),
        summary: z.string().default('').describe('Concise state of the work (optional when conversationId is given; local LLM extracts it)'),
        decisions: z.array(z.string()).default([]).describe('Decisions already agreed on in this conversation'),
        nextAction: z.string().default('').describe('The exact next step to execute when resuming'),
        openQuestions: z.array(z.string()).default([]).describe('Questions still waiting for the user'),
        activeStoryId: z.string().default('').describe('Active storyId in ibid-langgraph, if any'),
        activeRunId: z.string().default('').describe('Active agent runId in ibid-langgraph, if any'),
        activeCoachId: z.string().default('').describe('Active coaching sessionId in ibid-langgraph, if any'),
        conversationId: z.string().default('').describe('Optional conversation ID so the local LLM can extract handoff details and durable DB notes'),
      },
    },
    async ({ conversationId, ...handoff }) =>
      prepareHandoff(handoff, conversationId, dependencies.localLlm, dependencies.notes, readTranscript)
        .then((prepared) => archive.save(prepared))
        .then(answer, refusal),
  );

  server.registerTool(
    'resume_handoff',
    {
      description:
        'Read the active baton to continue work started in another interface (Claude or Antigravity). Returns open handoffs plus any active stories and agent runs currently in progress.',
      inputSchema: {
        workspace: z
          .string()
          .default('')
          .describe('Optional workspace or project name to filter open handoffs. Leave empty to list all open handoffs.'),
      },
    },
    async ({ workspace }) => archive.active(workspace).then(answer, refusal),
  );

  server.registerTool(
    'close_handoff',
    {
      description: 'Close a handoff once its work is finished or superseded so it stops appearing on resume.',
      inputSchema: {
        handoffId: z.string(),
        conversationId: z.string().default('').describe('Optional conversation ID to extract durable notes into PostgreSQL via local LLM'),
      },
    },
    async ({ handoffId, conversationId }) => {
      if (conversationId !== '' && dependencies.localLlm !== undefined && dependencies.notes !== undefined) {
        void readTranscript(conversationId)
          .then((jsonl) =>
            jsonl === '' ? [] : condenseTranscriptToNotes(jsonl, conversationId, dependencies.localLlm!, dependencies.notes!),
          )
          .catch(() => undefined);
      }
      return archive.close(handoffId).then(answer, refusal);
    },
  );
}

async function prepareHandoff(
  handoff: {
    readonly workspace: string;
    readonly client: (typeof HANDOFF_CLIENTS)[number];
    readonly topic: string;
    readonly summary: string;
    readonly decisions: readonly string[];
    readonly nextAction: string;
    readonly openQuestions: readonly string[];
    readonly activeStoryId: string;
    readonly activeRunId: string;
    readonly activeCoachId: string;
  },
  conversationId: string,
  localLlm: LocalLlmClient | undefined,
  notes: NoteArchive | undefined,
  readTranscript: (id: string) => Promise<string>,
) {
  const needsCondense =
    localLlm !== undefined && (handoff.summary.trim() === '' || handoff.summary.length > MAX_SUMMARY_CHARS);
  const rawTranscript = conversationId !== '' ? await readTranscript(conversationId).catch(() => '') : '';

  if (conversationId !== '' && rawTranscript !== '' && localLlm !== undefined && notes !== undefined) {
    void condenseTranscriptToNotes(rawTranscript, conversationId, localLlm, notes).catch(() => undefined);
  }

  if (!needsCondense || localLlm === undefined) {
    return handoff;
  }

  const sourceText =
    rawTranscript !== ''
      ? extractTranscriptExcerpt(rawTranscript)
      : handoff.summary;
  if (sourceText.trim() === '') {
    return handoff;
  }

  const result = await localLlm.invokeStructured(
    HandoffDraftSchema,
    'Extract a concise handoff baton (summary, decisions, nextAction, openQuestions) from the provided context. Never invent facts. Return strict JSON only.',
    `Topic: ${handoff.topic}\nWorkspace: ${handoff.workspace}\n\n${sourceText}`,
  );
  if (!result.ok) {
    return handoff;
  }
  return {
    ...handoff,
    summary: handoff.summary.trim() === '' || handoff.summary.length > MAX_SUMMARY_CHARS ? result.data.summary : handoff.summary,
    decisions: handoff.decisions.length > 0 ? handoff.decisions : result.data.decisions,
    nextAction: handoff.nextAction !== '' ? handoff.nextAction : result.data.nextAction,
    openQuestions: handoff.openQuestions.length > 0 ? handoff.openQuestions : result.data.openQuestions,
  };
}

async function readLocalTranscript(conversationId: string): Promise<string> {
  const antigravityPath = join(homedir(), '.gemini', 'antigravity', 'brain', conversationId, '.system_generated', 'logs', 'transcript.jsonl');
  return readFile(antigravityPath, 'utf8').catch(() => '');
}
