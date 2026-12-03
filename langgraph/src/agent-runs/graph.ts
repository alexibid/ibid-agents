import { END, START, StateGraph, interrupt, type BaseCheckpointSaver } from '@langchain/langgraph';
import { followUpFor } from './decision-issues.js';
import type { AgentFlowDefinition, FlowStep } from './definition.js';
import { handBackShapeOf, judgeHandBack } from './judge.js';
import { createLocalLlmClient, type LocalLlmClient } from '../local/local-llm.js';
import { followingStep, possibleFollowers, routeProblems } from './routes.js';
import { AgentRunState, type AgentRunStateUpdate, type AgentRunStateValue } from './state.js';

export interface RunInstruction {
  readonly agent: string;
  readonly step: string;
  readonly stepName: string;
  readonly doneBy: string;
  readonly calls: readonly string[];
  readonly task: string;
  readonly handBack: string;
  readonly skill: string;
  readonly request: string;
  readonly earlierResults: Readonly<Record<string, unknown>>;
  readonly lastResult: AgentRunStateValue['history'][number] | 'none';
  readonly executor?: 'local-image';
  readonly executorNote?: string;
}

export const MAX_ATTEMPTS = 3;
const USER = 'user';
export const LOCAL_IMAGE_NOTE =
  'Image sizing runs on the local model, not on Claude. Do not spawn a subagent for this step: when every output name and width is already known, call run_image_batch on ibid-langgraph with this runId, the absolute images folder and the list of jobs: it runs them all in parallel with no model turn; otherwise call run_local_image_sizing with this runId, the absolute images folder and the request. Use its report for the hand-back. If it returns an error (executor disabled, model unreachable, turn cap), stop, tell the user the error and wait; never do the sizing with Claude.';

export function buildAgentRunGraph(
  definition: AgentFlowDefinition,
  checkpointer?: BaseCheckpointSaver,
  localLlm: LocalLlmClient = createLocalLlmClient(),
) {
  const steps = definition.steps;
  const graph = new StateGraph(AgentRunState);

  steps.forEach((step) => {
    graph.addNode(step.id, async (state: AgentRunStateValue) => runStep(definition, step, state, localLlm));
  });

  steps.forEach((step) => {
    const destinations = [step.id, ...possibleFollowers(definition, step).map((follower) => follower.id), END];
    graph.addConditionalEdges(step.id as never, (state: AgentRunStateValue) => routeAfter(definition, step, state), destinations as never);
  });

  graph.addEdge(START, steps[0]?.id as never);
  return graph.compile(checkpointer === undefined ? {} : { checkpointer });
}

export type AgentRunGraph = ReturnType<typeof buildAgentRunGraph>;

async function runStep(
  definition: AgentFlowDefinition,
  step: FlowStep,
  state: AgentRunStateValue,
  localLlm: LocalLlmClient,
): Promise<AgentRunStateUpdate> {
  const handedBack: unknown = interrupt(instructionFor(definition, step, state));
  const judged = await judgeHandBack(step, handedBack, state.results, localLlm);
  const details = [...judged.details, ...routeProblems(definition, step, handedBack)];
  if (details.length === 0) {
    const last = followingStep(definition, step, { ...state.results, [step.id]: handedBack }) === undefined;
    const requiredFollowUp = last ? followUpFor(definition, state.linkedIssues) : 'none';
    return {
      status: last ? 'finished' : 'working',
      ...(requiredFollowUp === 'none' ? {} : { requiredFollowUp }),
      results: { [step.id]: handedBack },
      history: [{ step: step.id, passed: true, details: [] }],
    };
  }
  const attempts = (state.attempts[step.id] ?? 0) + 1;
  return {
    status: attempts >= MAX_ATTEMPTS ? 'needs-user' : 'working',
    attempts: { ...state.attempts, [step.id]: attempts },
    history: [{ step: step.id, passed: false, details }],
  };
}

function routeAfter(definition: AgentFlowDefinition, step: FlowStep, state: AgentRunStateValue): string {
  if (state.status === 'needs-user') {
    return END;
  }
  const last = state.history.at(-1);
  const passed = last?.step === step.id && last.passed;
  return passed ? (followingStep(definition, step, state.results)?.id ?? END) : step.id;
}

function instructionFor(definition: AgentFlowDefinition, step: FlowStep, state: AgentRunStateValue): RunInstruction {
  return {
    agent: definition.agent,
    step: step.id,
    stepName: step.name,
    doneBy: step.doneBy === USER ? USER : `/${step.doneBy}`,
    calls: step.calls.map((agent) => `/${agent}`),
    task: step.task,
    handBack: handBackShapeOf(step),
    skill: definition.skillFile,
    request: state.request,
    earlierResults: state.results,
    lastResult: state.history.at(-1) ?? 'none',
    ...(step.executor === undefined ? {} : { executor: step.executor, executorNote: LOCAL_IMAGE_NOTE }),
  };
}
