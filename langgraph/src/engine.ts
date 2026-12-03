#!/usr/bin/env node
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { SqliteSaver } from '@langchain/langgraph-checkpoint-sqlite';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import type { AgentRunFlow } from './agent-runs/agent-run-flow.js';
import { registerAgentRunTools } from './agent-runs/agent-run-tools.js';
import { decisionRunsIn } from './agent-runs/decision-issues.js';
import { PostgresBacklogArchive } from './backlog/backlog-archive.js';
import { PostgresBacklogProgress } from './backlog/backlog-progress.js';
import { EpicProgressReader } from './backlog/epic-progress.js';
import { registerBacklogTools } from './backlog/backlog-tools.js';
import { registerGithubIssueTools } from './backlog/github-issue-tools.js';
import { agentRunFlowOf, SKILLS_DIRECTORY } from './agent-runs/setup.js';
import { buildCoachGraph } from './coach/graph.js';
import { CoachFlow, type CoachReport } from './coach-flow.js';
import { agentRunsStateFile, readConfiguration } from './configuration.js';
import { observedGithubSync, tellMonitorSomethingChanged } from './backlog/observed-issue-sync.js';
import { changeTrackerOf, WorkspaceChanges } from './checks/workspace-changes.js';
import { CheckpointActiveStories } from './flow/checkpoint-active-stories.js';
import { buildFlowGraph } from './flow/graph.js';
import { ensureCommitConfirmedBeforeIssueWork } from './flow/story-commit-tools.js';
import { registerStoryTools, type StoryWorkspace } from './flow/story-tools.js';
import { latestStoryThreads } from './store/story-threads.js';
import { flowCostSince } from './journal/flow-cost.js';
import { PostgresFlowJournal } from './journal/flow-journal.js';

try {
  process.loadEnvFile(join(import.meta.dirname, '..', '.env'));
} catch {
}
import { PostgresHandoffArchive } from './handoff/handoff-archive.js';
import { registerHandoffTools } from './handoff/handoff-tools.js';
import { BackgroundTestRunner } from './local/background-test-runner.js';
import { registerBackgroundTestTools } from './local/background-test-tools.js';
import { registerContentWriterTools } from './local/content-writer.js';
import { createLocalLlmClient } from './local/local-llm.js';
import { registerImageSizingTools } from './local/image-sizing/register.js';
import { pythonScriptRunner, UPSCALE_TIMEOUT_MS } from './local/image-sizing/script-runner.js';
import { registerMemoryTools } from './memory/memory-tools.js';
import { PostgresNoteArchive } from './memory/note-archive.js';
import { Database } from './store/database.js';
import { StoryFlow } from './story-flow.js';
import { SheetReader } from './sheets/sheet-reader.js';
import { ACTIVITY_DIRECTORY, ActivityRecorder, activityFileOf, carriesToolCall } from './relay/server-activity.js';

const DEFAULT_COACH_WORKSPACE = '/Users/alexsantos/Projects/lemon-mart';
const database = new Database();

interface Flows {
  readonly storyFlow: StoryFlow;
  readonly coachFlow: CoachFlow;
  readonly workspace: StoryWorkspace;
}

async function createFlows(agentRuns: AgentRunFlow, backgroundTests: BackgroundTestRunner): Promise<Flows> {
  const { workspaceRoot, projectsDirectory, contractsDirectory, stateFile, coachStateFile } = readConfiguration();
  await mkdir(dirname(stateFile), { recursive: true });
  await mkdir(dirname(coachStateFile), { recursive: true });
  const sheets = new SheetReader(projectsDirectory);
  const changesOf = changeTrackerOf(workspaceRoot);
  const activeStories = new CheckpointActiveStories(stateFile, { agentRunsFile: agentRunsStateFile(), workspaceRoot });
  const storyGraph = buildFlowGraph(
    { workspaceRoot, sheets, contractsDirectory, changesOf, activeStories, backgroundTests },
    SqliteSaver.fromConnString(stateFile),
  );
  const storyFlow = new StoryFlow(storyGraph, new PostgresFlowJournal(database), observedGithubSync(database)).withChanges({
    changesOf,
    activeStories,
  });
  const coachFlow = new CoachFlow(buildCoachGraph({ contractsDirectory }, SqliteSaver.fromConnString(coachStateFile)));
  const workspace: StoryWorkspace = {
    storyIds: () => latestStoryThreads(stateFile).map(({ storyId }) => storyId),
    uncommittedAmong: async (files) => {
      const dirty = await new WorkspaceChanges(workspaceRoot).fingerprint();
      return files.filter((file) => file in dirty);
    },
    decisionRuns: () => decisionRunsIn(agentRunsStateFile(), agentRuns.definitions()),
  };
  return { storyFlow, coachFlow, workspace };
}

function answer(report: CoachReport) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(report, null, 2) }] };
}

function refusal(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return { content: [{ type: 'text' as const, text: message }], isError: true };
}

function registerCoachTools(server: McpServer, coachFlow: CoachFlow): void {
  server.registerTool(
    'start_coaching',
    {
      description:
        'Start a pair-programming coaching session (separate from ibid-workspace stories). Returns the sessionId and the first step the flow engine is waiting for.',
      inputSchema: {
        goal: z.string().describe('What the student wants to learn or build in this session'),
        workspaceRoot: z
          .string()
          .default(DEFAULT_COACH_WORKSPACE)
          .describe('Absolute path of the coaching workspace (defaults to lemon-mart)'),
      },
    },
    async (goal) => coachFlow.startCoaching(goal).then(answer, refusal),
  );

  server.registerTool(
    'submit_coach_step',
    {
      description:
        'Hand the result of the current coaching step to the coach flow. Validates outside-in design, bite-sized Angular 22 lessons, and student code.',
      inputSchema: {
        sessionId: z.string(),
        handBack: z.record(z.string(), z.unknown()).describe('The payload expected by the current coaching step'),
      },
    },
    async ({ sessionId, handBack }) => coachFlow.submit(sessionId, handBack).then(answer, refusal),
  );

  server.registerTool(
    'coach_status',
    {
      description: 'Read where a coaching session stands: what step the flow engine is waiting for, validated lesson blocks, and history.',
      inputSchema: { sessionId: z.string() },
    },
    async ({ sessionId }) => coachFlow.report(sessionId).then(answer, refusal),
  );
}

const server = new McpServer({ name: 'ibid-langgraph', version: '0.1.0' });
const agentRuns = await agentRunFlowOf(database);
const localLlm = createLocalLlmClient();
const backgroundTests = new BackgroundTestRunner({
  workspaceRoot: readConfiguration().workspaceRoot,
  localLlm,
});
const { storyFlow, coachFlow, workspace } = await createFlows(agentRuns, backgroundTests);
registerStoryTools(server, storyFlow, workspace, new EpicProgressReader(new PostgresBacklogArchive(database)), backgroundTests, localLlm);
registerBackgroundTestTools(server, backgroundTests);
registerContentWriterTools(server, localLlm);
registerCoachTools(server, coachFlow);
server.registerTool(
  'flow_cost',
  {
    description:
      'Measure what the stories started in the last days really ran: steps, failures, skipped repeats, test and screen steps, and steps done by agents, per story and on average.',
    inputSchema: { days: z.number().int().min(1).max(90).default(14) },
  },
  async ({ days }) =>
    flowCostSince(database, days).then(
      (cost) => ({ content: [{ type: 'text' as const, text: JSON.stringify(cost, null, 2) }] }),
      refusal,
    ),
);
const notes = new PostgresNoteArchive(database);
registerMemoryTools(server, notes);
registerHandoffTools(server, new PostgresHandoffArchive(database), { localLlm, notes });
registerAgentRunTools(server, agentRuns, (attempt) => ensureCommitConfirmedBeforeIssueWork(storyFlow, workspace, attempt), backgroundTests);
registerBacklogTools(server, new PostgresBacklogArchive(database), new PostgresBacklogProgress(database), tellMonitorSomethingChanged);
registerGithubIssueTools(server);
registerImageSizingTools(server, agentRuns, {
  llm: createLocalLlmClient({ timeoutMs: 60_000 }),
  run: pythonScriptRunner(join(SKILLS_DIRECTORY, 'image-editor', 'scripts', 'images.py')),
  pictures: pythonScriptRunner(join(SKILLS_DIRECTORY, 'image-editor', 'scripts', 'pictures.py'), UPSCALE_TIMEOUT_MS),
});
await server.connect(new StdioServerTransport());

const activity = new ActivityRecorder(activityFileOf(ACTIVITY_DIRECTORY, process.ppid));
const reportActivityFault = (error: unknown) => console.error(error instanceof Error ? error.message : String(error));
void activity.begin().catch(reportActivityFault);
process.stdin.on('data', (chunk: Buffer) => {
  if (carriesToolCall(chunk.toString('utf8'))) {
    void activity.heard().catch(reportActivityFault);
  }
});
