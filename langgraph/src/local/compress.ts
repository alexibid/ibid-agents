import { z } from 'zod';
import type { LocalLlmClient } from './local-llm.js';

const FALLBACK_TAIL_CHARS = 1500;

const FailureSummarySchema = z.object({
  rootCause: z.string().min(1),
  files: z.array(
    z.object({
      path: z.string().min(1),
      error: z.string().min(1),
    }),
  ),
});

export async function compressCommandFailure(
  command: string,
  outputTail: string,
  localLlm?: LocalLlmClient,
): Promise<string> {
  if (localLlm === undefined || outputTail.length <= FALLBACK_TAIL_CHARS) {
    return outputTail;
  }
  const result = await localLlm.invokeStructured(
    FailureSummarySchema,
    'Extract ONLY the exact failing tests, file paths, line numbers, and verbatim error messages from the command log. Never guess, infer, or invent causes not written in the log. Return strict JSON only.',
    `Command: ${command}\n\nLog:\n${outputTail}`,
  );
  if (!result.ok) {
    return outputTail.slice(-FALLBACK_TAIL_CHARS);
  }
  const files = result.data.files.map((item) => `- ${item.path}: ${item.error}`).join('\n');
  return files === '' ? result.data.rootCause : `${result.data.rootCause}\n${files}`;
}
