import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { conversationFields, conversationOf, type ConversationClient } from '../backlog/conversation.js';
import { ensureNoPendingDecision, PendingDecisionReviewError, type DecisionRunRecord } from '../agent-runs/decision-issues.js';
import { IssueNotFoundError, verifyGithubIssues } from '../agent-runs/github-link.js';
import { UNREADABLE_EPICS, type EpicProgress, type EpicProgressReader } from '../backlog/epic-progress.js';
import { setAntigravityTitle } from '../session/antigravity-title.js';
import type { BackgroundTestRunner } from '../local/background-test-runner.js';
import { withBackgroundTests } from '../local/background-test-tools.js';
import { compressCommandFailure } from '../local/compress.js';
import type { LocalLlmClient } from '../local/local-llm.js';
import { formatStoryStatus } from '../local/status-formatter.js';
import type { StoryFlow, StoryReport } from '../story-flow.js';
import { advanceSingleStory, confirmStoryOrEpic } from './story-commit-tools.js';
import type { StoryOrigin } from './state.js';

export { IssueNotFoundError, PendingDecisionReviewError };

type EpicReading = EpicProgress | 'no epic' | 'unreadable';

export interface StoryWorkspace {
  readonly storyIds: () => readonly string[];
  readonly uncommittedAmong: (files: readonly string[]) => Promise<string[]>;
  readonly decisionRuns?: () => readonly DecisionRunRecord[];
}

const issueUrl = z.string().url().describe('The GitHub issue of the story, such as https://github.com/owner/repo/issues/38');
const epicUrl = z.string().default('').describe('The GitHub issue of the epic the story belongs to, or empty when it has none');
const SCREEN_CONDITIONS = ['ui', 'behaviour', 'figures', 'workflows'] as const;

const EPIC_CACHE_TTL_MS = 60_000;
const MAX_DETAIL_CHARS = 2000;

export function registerStoryTools(
  server: McpServer,
  storyFlow: StoryFlow,
  workspace: StoryWorkspace,
  epics: Pick<EpicProgressReader, 'progressOf'> = UNREADABLE_EPICS,
  backgroundTests?: BackgroundTestRunner,
  localLlm?: LocalLlmClient,
): void {
  const epicCache = new Map<string, { readonly value: EpicReading; readonly expiresAt: number }>();

  const cachedEpicOf = async (origin: StoryOrigin): Promise<EpicReading> => {
    if (origin.epic === '') {
      return 'no epic';
    }
    const cached = epicCache.get(origin.epic);
    if (cached !== undefined && cached.expiresAt > Date.now()) {
      return cached.value;
    }
    const fresh = await epicOf(origin, epics);
    epicCache.set(origin.epic, { value: fresh, expiresAt: Date.now() + EPIC_CACHE_TTL_MS });
    return fresh;
  };

  const answer = async (report: StoryReport) => {
    const epic = await cachedEpicOf(report.origin);
    const compacted = await compressOversizedReport(report, localLlm);
    const enriched = withBackgroundTests({ ...compacted, epic }, backgroundTests);
    const statusUpdate = localLlm
      ? await formatStoryStatus(compacted, epic, enriched.backgroundTests ?? [], localLlm)
      : undefined;
    return text(statusUpdate === undefined ? enriched : { ...enriched, statusUpdate });
  };
  const compactWithTests = async (report: StoryReport) => {
    const epic = await cachedEpicOf(report.origin);
    const compacted = await compressOversizedReport(report, localLlm);
    const enriched = withBackgroundTests(slimReport(compacted) as unknown as Record<string, unknown>, backgroundTests);
    const statusUpdate = localLlm
      ? await formatStoryStatus(compacted, epic, enriched.backgroundTests ?? [], localLlm)
      : undefined;
    return compactText(statusUpdate === undefined ? enriched : { ...enriched, statusUpdate });
  };

  server.registerTool(
    'start_story',
    {
      description:
        'Start a user story the user has approved, from its GitHub issue. Returns the story id, its origin and the first thing the flow engine is waiting for.',
      inputSchema: {
        project: z.string().describe('The Nx project name, as in its project sheet'),
        title: z.string().describe('The user story in one sentence'),
        criteria: z.array(z.string()).min(1).describe('The acceptance criteria, one per entry'),
        issue: issueUrl,
        epic: epicUrl,
        ...conversationFields,
      },
    },
    async ({ issue, epic, client, conversationId, ...story }) =>
      originChecked({ issue, epic, ...conversationFrom(client, conversationId) })
        .then((origin) => ensureNoPendingDecision(origin, workspace.decisionRuns?.() ?? []))
        .then((origin) => storyFlow.startStory(story, origin))
        .then(answer, refusal),
  );

  server.registerTool(
    'submit_plan',
    {
      description: 'Hand the specialist plan to the flow engine. A rejected plan comes back with the problems to fix.',
      inputSchema: {
        storyId: z.string(),
        files: z.array(z.string()).describe('Every workspace path to create or change'),
        conditions: z
          .array(z.enum(SCREEN_CONDITIONS))
          .describe('What the change touches: ui for visual files, behaviour for component and route code, figures, workflows'),
        journey: z.string().default('').describe('The journey that covers the story, or empty'),
        reusedParts: z
          .array(z.string())
          .default([])
          .describe('The parts of the libraries the project sheet names under "Reuses" that were considered'),
        brief: z.string().default('').describe('What each later step needs to know: contracts, signatures, layers, edge cases'),
        followUps: z
          .array(z.string())
          .default([])
          .describe('Work outside this story worth doing later, such as a stale document; the project manager files it'),
      },
    },
    async ({ storyId, ...plan }) => storyFlow.submit(storyId, plan).then(compactWithTests, refusal),
  );

  server.registerTool(
    'submit_step',
    {
      description:
        'Hand the result of the current step to the flow engine, in the shape its instruction asked for. The flow engine verifies it, runs its own checks, and returns the next step or the exact failure.',
      inputSchema: {
        storyId: z.string(),
        handBack: z.record(z.string(), z.unknown()).describe('The evidence the current instruction asked for'),
      },
    },
    async ({ storyId, handBack }) => storyFlow.submit(storyId, handBack).then(compactWithTests, refusal),
  );

  server.registerTool(
    'story_status',
    {
      description:
        'Read where a story stands: its issue and epic with the epic progress, what the flow engine is waiting for, the remaining steps and the history.',
      inputSchema: { storyId: z.string() },
    },
    async ({ storyId }) => storyFlow.report(storyId).then(answer, refusal),
  );

  server.registerTool(
    'advance_to_commit',
    {
      description:
        'For a standalone story (or an existing epic commit run): run the commit phase (build, lint, rule checks, unit tests, validation, QA, UX, review, final verification). For stories in a multi-story epic, call advance_epic_to_commit instead so validation, QA, UX, review, and final verification run once for the whole epic.',
      inputSchema: { storyId: z.string() },
    },
    async ({ storyId }) => advanceSingleStory(storyFlow, workspace, storyId).then(answer, refusal),
  );

  server.registerTool(
    'advance_epic_to_commit',
    {
      description:
        'When the user asks to commit an epic (or a chosen set of implemented stories): runs build, lint, rule checks, unit tests, validation, browser QA, UX critique, review, and final verification ONCE across all implemented stories of the epic (observing any quick-change or manual edits in the project).',
      inputSchema: {
        epic: issueUrl.describe('The GitHub issue URL of the epic'),
        storyIds: z
          .array(z.string())
          .optional()
          .describe('Optional explicit implemented story IDs to commit together; defaults to every implemented story of the epic'),
      },
    },
    async ({ epic, storyIds }) =>
      storyFlow
        .advanceEpicToCommit(epic, workspace.storyIds(), {
          ...(storyIds !== undefined ? { storyIds } : {}),
          uncommittedAmong: workspace.uncommittedAmong,
        })
        .then(answer, refusal),
  );

  server.registerTool(
    'hold_story',
    {
      description:
        'Pause a story before the commit steps: nothing that judges the change (rule checks, unit tests, validation, browser QA, UX, review, final verification) runs until the user asks to commit again with advance_to_commit.',
      inputSchema: { storyId: z.string() },
    },
    async ({ storyId }) => storyFlow.holdForCommit(storyId).then(answer, refusal),
  );

  server.registerTool(
    'resume_story',
    {
      description:
        'Take up a story that stopped as needs-user after the user decided how to go on. It continues at the step that stopped, with fresh attempts. Pass the user\'s decision, in their words, when an agent asked a question: it is added to the brief every later step reads.',
      inputSchema: {
        storyId: z.string(),
        decision: z.string().default('').describe('The user\'s answer to the questions the agent asked, in their words'),
      },
    },
    async ({ storyId, decision }) => storyFlow.resume(storyId, decision).then(answer, refusal),
  );

  server.registerTool(
    'link_story_issue',
    {
      description: 'Record the GitHub issue, and the epic, of a story that started without one.',
      inputSchema: { storyId: z.string(), issue: issueUrl, epic: epicUrl },
    },
    async ({ storyId, issue, epic }) =>
      originChecked({ issue, epic })
        .then((origin) => storyFlow.linkOrigin(storyId, origin))
        .then(answer, refusal),
  );

  server.registerTool(
    'confirm_commit',
    {
      description:
        'Optional after the user commits a standalone finished story (or confirms an epic commit run): checks that none of its files is still uncommitted, marks its GitHub issue done, and closes the epic when every sub-issue is done. Does not block issue closure or /issue-review.',
      inputSchema: { storyId: z.string() },
    },
    async ({ storyId }) =>
      confirmStoryOrEpic(storyFlow, workspace, storyId).then(
        (result) => (result.single !== undefined ? answer(result.single) : text({ epic: result.epic, confirmed: result.confirmed })),
        refusal,
      ),
  );

  server.registerTool(
    'confirm_epic_commit',
    {
      description:
        'After the user commits a finished epic: checks that none of its finished stories has uncommitted files, marks every story done in the database, and closes the epic in the database and then on GitHub. This is the only way an epic closes. Required before running /project-manager follow-ups for that epic.',
      inputSchema: { epic: issueUrl.describe('The GitHub issue URL of the epic') },
    },
    async ({ epic }) =>
      storyFlow
        .confirmEpicCommit(epic, workspace.storyIds(), workspace.uncommittedAmong)
        .then((confirmed) => text({ epic, confirmed }), refusal),
  );

  server.registerTool(
    'sync_github',
    {
      description:
        'Write the database state of every story onto its GitHub issue: one status label, the status comment, closing committed or abandoned stories. The database is the source of truth; GitHub never changes it, and any GitHub difference is repaired on GitHub and reported in the detail. Epics are closed only by confirm_epic_commit. Returns one line per story and whether everything is up to date.',
      inputSchema: {},
    },
    async () => syncedStories(storyFlow, workspace).then(text, refusal),
  );

  server.registerTool(
    'abandon_story',
    {
      description:
        'Close a story the user decided not to finish, so it stops holding its files and no longer counts as in progress. Its backlog row is closed in the database (also when run again on an already abandoned story) and its issue is closed on GitHub as not planned. Its changes stay in the tree.',
      inputSchema: { storyId: z.string() },
    },
    async ({ storyId }) => storyFlow.abandon(storyId).then(answer, refusal),
  );

  server.registerTool(
    'set_conversation_title',
    {
      description:
        'Antigravity only: rename the current conversation in plain words, in the user\'s language, with no numbers or #, such as "Livro no desktop › Abrir e fechar suave". The id is the folder name under ~/.gemini/antigravity/brain/ that holds this conversation.',
      inputSchema: { conversationId: z.string(), title: z.string().min(1).max(80) },
    },
    async ({ conversationId, title }) =>
      setAntigravityTitle(conversationId, title).then((kept) => text({ title: kept }), refusal),
  );
}

export async function syncedStories(storyFlow: StoryFlow, workspace: StoryWorkspace) {
  const reports = await Promise.all(workspace.storyIds().map((storyId) => storyFlow.report(storyId)));
  const stories = [];
  for (const report of storiesToSync(reports)) {
    const synced = await storyFlow.resync(report.storyId, await workspace.uncommittedAmong(report.files));
    stories.push({ storyId: report.storyId, issue: synced.origin.issue, status: synced.status, github: synced.github });
  }
  const decisionRuns = (workspace.decisionRuns?.() ?? []).map(({ runId, agent, finishedOn, linkedIssues, followUpStatus }) => ({
    runId,
    agent,
    finishedOn,
    linkedIssues,
    followUpStatus,
  }));
  const failed = stories.filter(({ github }) => github.state === 'failed');
  return {
    allUpToDate: failed.length === 0,
    on: new Date().toISOString(),
    stories,
    ...(decisionRuns.length > 0 ? { decisionRuns } : {}),
  };
}

export { ensureNoPendingDecision };

export function storiesToSync(reports: readonly StoryReport[]): StoryReport[] {
  const byIssue = new Map<string, StoryReport>();
  for (const report of reports.filter(({ origin }) => origin.issue !== '' || origin.epic !== '')) {
    const key = report.origin.issue !== '' ? report.origin.issue : `epic:${report.origin.epic}`;
    const kept = byIssue.get(key);
    if (kept === undefined || (kept.status === 'abandoned' && report.status !== 'abandoned')) {
      byIssue.set(key, report);
    }
  }
  return [...byIssue.values()];
}

function conversationFrom(client: ConversationClient, conversationId: string) {
  const conversation = conversationOf(client, conversationId);
  return conversation === undefined ? {} : { conversation };
}

async function originChecked(origin: StoryOrigin): Promise<StoryOrigin> {
  await verifyGithubIssues([origin.issue, origin.epic]);
  return origin;
}

async function epicOf(origin: StoryOrigin, epics: Pick<EpicProgressReader, 'progressOf'>): Promise<EpicReading> {
  if (origin.epic === '') {
    return 'no epic';
  }
  return epics.progressOf(origin.epic).catch(() => 'unreadable' as const);
}

async function compressOversizedReport(report: StoryReport, localLlm?: LocalLlmClient): Promise<StoryReport> {
  if (localLlm === undefined || report.next === 'nothing' || report.next.lastResult === 'none') {
    return report;
  }
  const joined = report.next.lastResult.details.join('\n');
  if (joined.length <= MAX_DETAIL_CHARS) {
    return report;
  }
  const summary = await compressCommandFailure(report.next.lastResult.step, joined, localLlm);
  return {
    ...report,
    next: {
      ...report.next,
      lastResult: { ...report.next.lastResult, details: [summary] },
    },
  };
}

function slimReport(report: StoryReport): StoryReport {
  const trimmedHistory = report.history.length <= 3 ? report.history : report.history.slice(-3);
  const trimmedFiles = report.next === 'nothing' || report.files.length <= 8 ? report.files : report.files.slice(0, 8);
  return { ...report, history: trimmedHistory, files: trimmedFiles };
}

function compactText(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }] };
}

function text(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] };
}

function refusal(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return { content: [{ type: 'text' as const, text: message }], isError: true };
}
