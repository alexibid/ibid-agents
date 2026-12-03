import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { LocalLlmClient } from './local-llm.js';

export interface ContentWriteRequest {
  readonly apiUrl?: string | undefined;
  readonly pageId: string;
  readonly language: string;
  readonly title?: string | undefined;
  readonly slug?: string | undefined;
  readonly content: string;
  readonly summary?: string | undefined;
  readonly dryRun?: boolean | undefined;
}

export interface ContentWriteResult {
  readonly ok: boolean;
  readonly pageId: string;
  readonly language: string;
  readonly formattedHtml: string;
  readonly warnings: readonly string[];
  readonly persisted: boolean;
  readonly status?: number;
}

const DEFAULT_API_URL = 'http://127.0.0.1:4510';
const WRITE_TIMEOUT_MS = 10_000;
const FORBIDDEN_TERMS = ['prancha', 'prancheta', 'painel de apresentação', 'mesa de trabalho', 'memória descritiva'];

const FormattedContentSchema = z.object({
  formattedHtml: z.string().min(1),
  warnings: z.array(z.string()).default([]),
});

export async function formatAndPersistContent(
  request: ContentWriteRequest,
  localLlm?: LocalLlmClient,
  fetchImpl: typeof fetch = fetch,
): Promise<ContentWriteResult> {
  const { formattedHtml, warnings } = await prepareContent(request.content, request.language, localLlm);
  if (request.dryRun === true) {
    return { ok: true, pageId: request.pageId, language: request.language, formattedHtml, warnings, persisted: false };
  }
  const baseUrl = (request.apiUrl ?? DEFAULT_API_URL).replace(/\/+$/, '');
  const endpoint = `${baseUrl}/api/v1/pages/${encodeURIComponent(request.pageId)}`;
  const body = {
    language: request.language,
    content: formattedHtml,
    ...(request.title !== undefined ? { title: request.title } : {}),
    ...(request.slug !== undefined ? { slug: request.slug } : {}),
    ...(request.summary !== undefined ? { summary: request.summary } : {}),
  };
  const response = await fetchImpl(endpoint, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(WRITE_TIMEOUT_MS),
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`Content API HTTP ${response.status}: ${detail || response.statusText}`);
  }
  return {
    ok: true,
    pageId: request.pageId,
    language: request.language,
    formattedHtml,
    warnings,
    persisted: true,
    status: response.status,
  };
}

async function prepareContent(
  content: string,
  language: string,
  localLlm?: LocalLlmClient,
): Promise<{ readonly formattedHtml: string; readonly warnings: readonly string[] }> {
  const staticWarnings = FORBIDDEN_TERMS.filter((term) => content.toLowerCase().includes(term)).map(
    (term) => `Forbidden term detected: "${term}"`,
  );
  if (localLlm === undefined) {
    return { formattedHtml: content, warnings: staticWarnings };
  }
  const result = await localLlm.invokeStructured(
    FormattedContentSchema,
    `Split the given ${language} text into short semantic HTML paragraphs (<p>...</p>, max ~2 short sentences or ~45 words per paragraph; preserve existing headings/lists and never invent or reword content). Flag any forbidden editorial terms in warnings. Return strict JSON only.`,
    content,
  );
  if (!result.ok) {
    return { formattedHtml: content, warnings: staticWarnings };
  }
  return {
    formattedHtml: result.data.formattedHtml,
    warnings: [...new Set([...staticWarnings, ...result.data.warnings])],
  };
}

function answer(found: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(found) }] };
}

function refusal(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return { content: [{ type: 'text' as const, text: message }], isError: true };
}

export function registerContentWriterTools(server: McpServer, localLlm?: LocalLlmClient): void {
  server.registerTool(
    'write_content_local',
    {
      description:
        'Format approved editorial content into short HTML paragraphs via the local LLM, check editorial constraints, and persist it directly to PostgreSQL via the ibid-website API (127.0.0.1:4510) so SSG pages regenerate automatically.',
      inputSchema: {
        apiUrl: z.string().default(DEFAULT_API_URL).describe('Base URL of the local ibid-website API'),
        pageId: z.string().describe('Target page ID in PostgreSQL'),
        language: z.string().describe('BCP-47 language code, such as pt-PT, en, es, fr, or de'),
        title: z.string().optional().describe('Optional page title'),
        slug: z.string().optional().describe('Optional page slug'),
        content: z.string().describe('Approved text or HTML content to format and persist'),
        summary: z.string().optional().describe('Optional short page summary'),
        dryRun: z.boolean().default(false).describe('When true, formats and validates via local LLM without calling the API'),
      },
    },
    async (request) => formatAndPersistContent(request, localLlm).then(answer, refusal),
  );
}
