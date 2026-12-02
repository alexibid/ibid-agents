import { describe, expect, it } from 'vitest';
import type { StoryReport } from '../story-flow.js';
import type { LocalLlmClient } from './local-llm.js';
import { formatStoryStatus } from './status-formatter.js';

const BASE_REPORT: StoryReport = {
  storyId: 'ibid-website-1',
  project: 'ibid-website',
  origin: {
    issue: 'https://github.com/alexibid/ibid-website/issues/22',
    epic: 'https://github.com/alexibid/ibid-website/issues/36',
  },
  status: 'working',
  phase: 'building',
  files: [],
  github: { state: 'updated', on: '10:30', detail: '' },
  next: {
    waitingFor: 'step',
    step: 'implement',
    doneBy: '/developer',
    models: { claude: 'sonnet', antigravity: 'inherit' },
    story: { project: 'ibid-website', title: 'Keyboard', criteria: [] },
    brief: '',
    task: 'Implement keyboard handling',
    contracts: [],
    projectRules: '',
    coreRules: '',
    lastResult: 'none',
    handBack: '{}',
  },
  remainingSteps: ['implement', 'final-verification'],
  attempts: {},
  history: [{ step: 'plan', passed: true, details: [] }],
  followUps: [],
  recorded: true,
};

describe('formatStoryStatus', () => {
  it('uses localLlm output when available', async () => {
    const localLlm: LocalLlmClient = {
      invokeStructured: async () => ({
        ok: true,
        data: { statusUpdate: '- [✅ Concluído] **plan**\n- [🔄 Em curso] **implement (/developer)**' },
      }) as never,
    };

    const status = await formatStoryStatus(
      BASE_REPORT,
      { url: 'https://github.com/alexibid/ibid-website/issues/36', title: 'Livro', implemented: 16, committed: 4, total: 18, state: 'open' },
      [],
      localLlm,
    );
    expect(status).toContain('📘 Épico: Livro — 16/18 stories implementadas, épico aberto até o commit ser confirmado (#36)');
    expect(status).toContain('- [✅ Concluído] **plan**');
  });

  it('falls back to deterministic formatting when localLlm fails', async () => {
    const localLlm: LocalLlmClient = {
      invokeStructured: async () => ({ ok: false, error: 'offline' }),
    };

    const status = await formatStoryStatus(
      BASE_REPORT,
      { url: 'https://github.com/alexibid/ibid-website/issues/36', title: 'Livro', implemented: 16, committed: 4, total: 18, state: 'open' },
      [],
      localLlm,
    );
    expect(status).toContain('📘 Épico: Livro — 16/18 stories implementadas, épico aberto até o commit ser confirmado (#36)');
    expect(status).toContain('📄 Story: ibid-website-1 (ibid-website) — a construir (#22)');
    expect(status).toContain('🔗 GitHub: atualizado às 10:30 ✅');
    expect(status).toContain('[🔄 Em curso] **implement (/developer)**');
  });

  it('says GitHub only documents the database when it was not written yet', async () => {
    const status = await formatStoryStatus(
      { ...BASE_REPORT, github: { state: 'not checked', on: '', detail: '' } },
      'no epic',
      [],
    );

    expect(status).toContain('GitHub: só documenta a base de dados');
    expect(status).not.toContain('por sincronizar');
  });
});
