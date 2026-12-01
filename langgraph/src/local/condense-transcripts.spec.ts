import { describe, expect, it } from 'vitest';
import type { NewNote, Note } from '../memory/note.js';
import type { NoteArchive } from '../memory/note-archive.js';
import { condenseTranscriptToNotes, extractTranscriptExcerpt } from './condense-transcripts.js';
import type { LocalLlmClient } from './local-llm.js';

function fakeArchive(saved: NewNote[]): NoteArchive {
  return {
    remember: async (note) => {
      saved.push(note);
      return { ...note, id: '1', status: 'done', createdOn: '', updatedOn: '' } as Note;
    },
    recall: async () => [],
    stillOpen: async () => [],
    changeStatus: async () => {
      throw new Error('unused');
    },
    plans: async () => [],
    forget: async () => undefined,
  };
}

describe('condenseTranscriptToNotes', () => {
  it('should extract user and assistant text while skipping tool payloads', () => {
    const jsonl = [
      JSON.stringify({ message: { role: 'user', content: 'Close the epic' } }),
      JSON.stringify({ message: { role: 'assistant', content: [{ type: 'tool_use', name: 'read_backlog' }, { type: 'text', text: 'Epic closed.' }] } }),
    ].join('\n');

    expect(extractTranscriptExcerpt(jsonl)).toBe('user: Close the epic\nassistant: Epic closed.');
  });

  it('should condense transcript locally and persist notes into NoteArchive', async () => {
    const saved: NewNote[] = [];
    const fakeLocal: LocalLlmClient = {
      invokeStructured: async () => ({
        ok: true,
        data: {
          notes: [
            {
              kind: 'decision',
              project: 'ibid-agents',
              title: 'Use Postgres as single source of truth',
              body: 'Write DB first and emit SSE before syncing GitHub.',
              keywords: ['postgres', 'sse'],
              sources: ['langgraph/src/backlog/observed-issue-sync.ts'],
            },
          ],
        },
      }) as never,
    };

    const jsonl = JSON.stringify({ message: { role: 'user', content: 'Keep DB as single source of truth' } });
    const result = await condenseTranscriptToNotes(jsonl, 'conv-1', fakeLocal, fakeArchive(saved));

    expect(result).toHaveLength(1);
    expect(saved).toHaveLength(1);
    expect(saved[0]?.title).toBe('Use Postgres as single source of truth');
  });
});
