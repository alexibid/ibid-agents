import { z } from 'zod';
import { NOTE_KINDS, type NewNote } from '../memory/note.js';
import type { NoteArchive } from '../memory/note-archive.js';
import type { LocalLlmClient } from './local-llm.js';

const MAX_EXCERPT_CHARS = 8000;

const CondensedNotesSchema = z.object({
  notes: z.array(
    z.object({
      kind: z.enum(NOTE_KINDS),
      project: z.string().min(1),
      title: z.string().min(1),
      body: z.string().min(1),
      keywords: z.array(z.string()).default([]),
      sources: z.array(z.string()).default([]),
    }),
  ),
});

export function extractTranscriptExcerpt(jsonlContent: string): string {
  const lines = jsonlContent.split('\n').filter((line) => line.trim() !== '');
  const turns: string[] = [];
  for (const line of lines) {
    try {
      const entry = JSON.parse(line) as {
        role?: string;
        message?: { role?: string; content?: unknown };
      };
      const role = entry.message?.role ?? entry.role;
      if (role !== 'user' && role !== 'assistant') {
        continue;
      }
      const text = textFromContent(entry.message?.content);
      if (text !== '') {
        turns.push(`${role}: ${text.slice(0, 600)}`);
      }
    } catch {
      continue;
    }
  }
  const joined = turns.join('\n');
  return joined.length <= MAX_EXCERPT_CHARS ? joined : joined.slice(-MAX_EXCERPT_CHARS);
}

function textFromContent(content: unknown): string {
  if (typeof content === 'string') {
    return content.trim();
  }
  if (!Array.isArray(content)) {
    return '';
  }
  return content
    .filter((block): block is { type?: string; text?: string } => typeof block === 'object' && block !== null && block.type === 'text')
    .map((block) => block.text ?? '')
    .join(' ')
    .trim();
}

export async function condenseTranscriptToNotes(
  jsonlContent: string,
  conversationId: string,
  localLlm: LocalLlmClient,
  archive: NoteArchive,
): Promise<readonly NewNote[]> {
  const excerpt = extractTranscriptExcerpt(jsonlContent);
  if (excerpt === '') {
    return [];
  }
  const result = await localLlm.invokeStructured(
    CondensedNotesSchema,
    'Extract only durable decisions, plans, or research findings from this conversation excerpt as concise notes. Return strict JSON only.',
    `Conversation: ${conversationId}\n\n${excerpt}`,
  );
  if (!result.ok) {
    return [];
  }
  const saved: NewNote[] = [];
  for (const note of result.data.notes) {
    await archive.remember(note);
    saved.push(note);
  }
  return saved;
}
