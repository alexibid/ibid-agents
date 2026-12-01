import type { AgentFlowDefinition, FlowStep } from './definition.js';

type Results = Readonly<Record<string, unknown>>;

export function followingStep(definition: AgentFlowDefinition, step: FlowStep, results: Results): FlowStep | undefined {
  return stepAfterOn(definition, step, chosenRoute(definition, results));
}

export function possibleFollowers(definition: AgentFlowDefinition, step: FlowStep): FlowStep[] {
  const routes = definition.route?.values ?? [''];
  return [...new Set(routes.flatMap((route) => stepAfterOn(definition, step, route) ?? []))];
}

export function routeProblems(definition: AgentFlowDefinition, step: FlowStep, handedBack: unknown): string[] {
  const route = definition.route;
  if (route === undefined || route.step !== step.id || route.values.includes(textAt(handedBack, route.field))) {
    return [];
  }
  return [`"${route.field}" must be one of: ${route.values.join(', ')}.`];
}

function stepAfterOn(definition: AgentFlowDefinition, step: FlowStep, route: string): FlowStep | undefined {
  const later = definition.steps.slice(definition.steps.findIndex((candidate) => candidate.id === step.id) + 1);
  return later.find((candidate) => candidate.onlyFor === undefined || candidate.onlyFor === route);
}

function chosenRoute({ route }: AgentFlowDefinition, results: Results): string {
  if (route === undefined) {
    return '';
  }
  const chosen = textAt(results[route.step], route.field);
  return route.values.includes(chosen) ? chosen : (route.values[0] ?? '');
}

function textAt(record: unknown, field: string): string {
  const value = typeof record === 'object' && record !== null ? (record as Results)[field] : '';
  return typeof value === 'string' ? value : '';
}
