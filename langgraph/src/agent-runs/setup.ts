import { mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { SqliteSaver } from '@langchain/langgraph-checkpoint-sqlite';
import { PostgresBacklogArchive } from '../backlog/backlog-archive.js';
import { BacklogKeeper } from '../backlog/backlog-keeper.js';
import { PostgresBacklogProgress } from '../backlog/backlog-progress.js';
import type { IssueSync } from '../backlog/issue-sync.js';
import { observedGithubSync } from '../backlog/observed-issue-sync.js';
import { agentRunsStateFile } from '../configuration.js';
import type { Database } from '../store/database.js';
import { AgentRunFlow } from './agent-run-flow.js';
import { agentFlowsIn } from './definition.js';
import { PostgresRunJournal } from './run-journal.js';

const PACKAGE_ROOT = resolve(import.meta.dirname, '..', '..');
export const SKILLS_DIRECTORY = join(PACKAGE_ROOT, '..', 'skills');

export async function agentRunFlowOf(database: Database, issues: IssueSync = observedGithubSync(database)): Promise<AgentRunFlow> {
  const stateFile = agentRunsStateFile();
  await mkdir(dirname(stateFile), { recursive: true });
  const checkpointer = SqliteSaver.fromConnString(stateFile);
  const keeper = new BacklogKeeper(new PostgresBacklogArchive(database), new PostgresBacklogProgress(database));
  return new AgentRunFlow(await agentFlowsIn(SKILLS_DIRECTORY), checkpointer, new PostgresRunJournal(database), keeper, issues);
}
