import { z } from 'zod';

export type LocalInvocationResult<T> = { readonly ok: true; readonly data: T } | { readonly ok: false; readonly error: string };

export interface LocalLlmClient {
  invokeStructured<S extends z.ZodType>(
    schema: S,
    system: string,
    user: string,
  ): Promise<LocalInvocationResult<z.infer<S>>>;
}

export interface LocalLlmOptions {
  readonly baseUrl?: string;
  readonly model?: string;
  readonly timeoutMs?: number;
  readonly enabled?: boolean;
  readonly fetchImpl?: typeof fetch;
}

const DEFAULT_BASE_URL = 'http://127.0.0.1:11434';
const DEFAULT_MODEL = 'qwen3:8b';
const DEFAULT_TIMEOUT_MS = 12000;

export function createLocalLlmClient(options: LocalLlmOptions = {}): LocalLlmClient {
  const baseUrl = (options.baseUrl ?? process.env['LOCAL_LLM_URL'] ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
  const model = options.model ?? process.env['LOCAL_LLM_MODEL'] ?? DEFAULT_MODEL;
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
          const response = await fetchFn(`${baseUrl}/api/chat`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            signal: AbortSignal.timeout(timeoutMs),
            body: JSON.stringify({
              model,
              stream: false,
              keep_alive: -1,
              format: jsonSchema,
              options: { temperature: 0 },
              messages: [
                { role: 'system', content: system },
                { role: 'user', content: user },
              ],
            }),
          });
          if (!response.ok) {
            return { ok: false, error: `Local LLM HTTP ${response.status}` };
          }
          const payload = (await response.json()) as { message?: { content?: string } };
          const rawContent = payload.message?.content ?? '';
          const parsedJson: unknown = JSON.parse(rawContent);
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
