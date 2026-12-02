import { z } from 'zod';

export type LocalLlmBackend = 'ollama' | 'mlx';

export type LocalInvocationResult<T> = { readonly ok: true; readonly data: T } | { readonly ok: false; readonly error: string };

export interface LocalLlmClient {
  invokeStructured<S extends z.ZodType>(
    schema: S,
    system: string,
    user: string,
  ): Promise<LocalInvocationResult<z.infer<S>>>;
}

export interface LocalLlmOptions {
  readonly backend?: LocalLlmBackend;
  readonly baseUrl?: string;
  readonly model?: string;
  readonly timeoutMs?: number;
  readonly enabled?: boolean;
  readonly fetchImpl?: typeof fetch;
}

const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';
const DEFAULT_MLX_URL = 'http://127.0.0.1:11435';
const DEFAULT_OLLAMA_MODEL = 'qwen3:8b';
const DEFAULT_MLX_MODEL = 'mlx-community/Qwen3-8B-4bit';
const DEFAULT_TIMEOUT_MS = 30_000;

export function createLocalLlmClient(options: LocalLlmOptions = {}): LocalLlmClient {
  const backend: LocalLlmBackend =
    options.backend ?? (process.env['LOCAL_LLM_BACKEND'] === 'ollama' ? 'ollama' : 'mlx');
  const defaultUrl = backend === 'mlx' ? DEFAULT_MLX_URL : DEFAULT_OLLAMA_URL;
  const defaultModel = backend === 'mlx' ? DEFAULT_MLX_MODEL : DEFAULT_OLLAMA_MODEL;
  const baseUrl = (options.baseUrl ?? process.env['LOCAL_LLM_URL'] ?? defaultUrl).replace(/\/+$/, '');
  const model = options.model ?? process.env['LOCAL_LLM_MODEL'] ?? defaultModel;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const enabled = options.enabled ?? process.env['LOCAL_LLM_ENABLED'] === '1';
  const fetchFn = options.fetchImpl ?? fetch;

  let queue: Promise<unknown> = Promise.resolve();

  function serialize<T>(work: () => Promise<T>): Promise<T> {
    const run = queue.then(work, work);
    queue = run.catch(() => undefined);
    return run;
  }

  return {
    async invokeStructured<S extends z.ZodType>(
      schema: S,
      system: string,
      user: string,
    ): Promise<LocalInvocationResult<z.infer<S>>> {
      if (!enabled) {
        return { ok: false, error: 'Local LLM is disabled.' };
      }
      return serialize(async () => {
        try {
          const jsonSchema = z.toJSONSchema(schema);
          const { endpoint, body } = buildRequest(backend, baseUrl, model, jsonSchema, system, user);
          const response = await fetchFn(endpoint, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            signal: AbortSignal.timeout(timeoutMs),
            body: JSON.stringify(body),
          });
          if (!response.ok) {
            return { ok: false, error: `Local LLM HTTP ${response.status}` };
          }
          const payload = (await response.json()) as Record<string, unknown>;
          const rawContent = extractContent(backend, payload);
          const parsedJson: unknown = JSON.parse(stripCodeFence(rawContent));
          const checked = schema.safeParse(parsedJson);
          if (!checked.success) {
            return { ok: false, error: checked.error.issues.map((issue) => issue.message).join('; ') };
          }
          return { ok: true, data: checked.data };
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
      });
    },
  };
}

function buildRequest(
  backend: LocalLlmBackend,
  baseUrl: string,
  model: string,
  jsonSchema: Record<string, unknown>,
  system: string,
  user: string,
): { readonly endpoint: string; readonly body: Record<string, unknown> } {
  if (backend === 'mlx') {
    return {
      endpoint: `${baseUrl}/v1/chat/completions`,
      body: {
        model,
        temperature: 0,
        messages: [
          {
            role: 'system',
            content: `${system}\nReturn strictly valid JSON matching this schema: ${JSON.stringify(jsonSchema)} /no_think`,
          },
          { role: 'user', content: user },
        ],
      },
    };
  }
  return {
    endpoint: `${baseUrl}/api/chat`,
    body: {
      model,
      stream: false,
      keep_alive: -1,
      format: jsonSchema,
      options: { temperature: 0 },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    },
  };
}

function extractContent(backend: LocalLlmBackend, payload: Record<string, unknown>): string {
  if (backend === 'mlx') {
    const choices = payload['choices'] as Array<{ message?: { content?: string } }> | undefined;
    return choices?.[0]?.message?.content ?? '';
  }
  const message = payload['message'] as { content?: string } | undefined;
  return message?.content ?? '';
}

function stripCodeFence(raw: string): string {
  const withoutThink = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fenced = withoutThink.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced?.[1]?.trim() ?? withoutThink;
}
