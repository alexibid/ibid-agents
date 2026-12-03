import { z } from 'zod';
import type { EpicProgress } from '../backlog/epic-progress.js';
import type { StoryReport } from '../story-flow.js';
import type { BackgroundTestJob } from './background-test-runner.js';
import type { LocalLlmClient } from './local-llm.js';

type EpicReading = EpicProgress | 'no epic' | 'unreadable';

const StatusUpdateSchema = z.object({
  statusUpdate: z.string().min(1),
});

export async function formatStoryStatus(
  report: StoryReport,
  epic: EpicReading,
  backgroundTests: readonly BackgroundTestJob[],
  localLlm?: LocalLlmClient,
): Promise<string> {
  const header = headerLines(report, epic).join('\n');
  const fallback = deterministicStatus(report, epic, backgroundTests);
  if (localLlm === undefined) {
    return fallback;
  }
  const facts = {
    storyId: report.storyId,
    project: report.project ?? '',
    status: report.status,
    phase: report.phase,
    next: report.next === 'nothing' ? 'nothing' : { step: report.next.step, doneBy: report.next.doneBy },
    remainingSteps: report.remainingSteps,
    recentHistory: report.history.slice(-3).map((entry) => ({ step: entry.step, passed: entry.passed })),
    backgroundTests: backgroundTests.map((job) => ({
      jobId: job.jobId,
      status: job.status,
      command: job.effectiveCommand,
      summary: job.summary ?? '',
    })),
  };
  const result = await localLlm.invokeStructured(
    StatusUpdateSchema,
    'Format ONLY the Portuguese (PT-PT) bullet list for this story using ONLY the provided facts. Each bullet MUST be on its own newline starting with "- [✅ Concluído]", "- [🔄 Em curso]", "- [⏳ Pendente]", or "- [❌ Bloqueado]". Never put two bullets on the same line and never output header lines. Return strict JSON only.',
    JSON.stringify(facts),
  );
  return result.ok ? `${header}\n\n${result.data.statusUpdate}` : fallback;
}

function headerLines(report: StoryReport, epic: EpicReading): string[] {
  const lines: string[] = [];
  if (epic !== 'no epic') {
    if (epic === 'unreadable') {
      lines.push(`📘 Épico: progresso indisponível (${issueTag(report.origin.epic)})`);
    } else {
      lines.push(`📘 Épico: ${epic.title} — ${epicProgressText(epic)} (${issueTag(report.origin.epic)})`);
    }
  }
  const storyRef = issueTag(report.origin.issue || report.origin.epic);
  lines.push(`📄 Story: ${report.storyId} (${report.project ?? ''}) — ${phaseLabel(report)}${storyRef === '' ? '' : ` (${storyRef})`}`);
  lines.push(githubLine(report));
  return lines;
}

export function deterministicStatus(
  report: StoryReport,
  epic: EpicReading,
  backgroundTests: readonly BackgroundTestJob[],
): string {
  const lines = headerLines(report, epic);
  lines.push('');

  for (const entry of report.history.slice(-3)) {
    const icon = entry.passed ? '✅ Concluído' : '❌ Bloqueado';
    lines.push(`- [${icon}] **${entry.step}**`);
  }
  if (report.next !== 'nothing') {
    lines.push(`- [🔄 Em curso] **${report.next.step} (${report.next.doneBy})**`);
  }
  for (const step of report.remainingSteps.slice(report.next === 'nothing' ? 0 : 1, 4)) {
    lines.push(`- [⏳ Pendente] **${step}**`);
  }
  for (const job of backgroundTests) {
    const icon = job.status === 'passed' ? '✅ Concluído' : '❌ Bloqueado';
    lines.push(`- [${icon}] **Testes em background (${job.jobId})**: ${job.summary ?? job.status}`);
  }
  return lines.join('\n');
}

export function epicProgressText({ implemented, total, state }: EpicProgress): string {
  const stories = `${implemented}/${total} stories implementadas`;
  return state === 'closed' ? `${stories}, épico fechado` : `${stories}, épico aberto até o commit ser confirmado`;
}

function phaseLabel(report: StoryReport): string {
  if (report.status === 'implemented') {
    return 'implementada';
  }
  if (report.phase === 'commit' || report.status === 'finished') {
    return 'commit';
  }
  return 'a construir';
}

function githubLine(report: StoryReport): string {
  if (report.github.state === 'updated') {
    return `🔗 GitHub: atualizado às ${report.github.on} ✅`;
  }
  if (report.github.state === 'failed') {
    return `⚠️ GitHub: não atualizado — ${report.github.detail}`;
  }
  if (report.github.state === 'not linked') {
    return '⚠️ GitHub: a story não tem issue';
  }
  return 'ℹ️ GitHub: só documenta a base de dados; ainda não foi escrito nesta sessão (sync_github)';
}

function issueTag(url: string): string {
  const number = url.split('/').pop() ?? '';
  return number === '' ? '' : `#${number}`;
}
