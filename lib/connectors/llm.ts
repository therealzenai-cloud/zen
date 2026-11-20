/**
 * LLM connector — backs agent & Wizard chat through the Vercel AI Gateway.
 *
 * Mirrors the brain.ts provider shape: a real `gateway` provider (default) that
 * calls the AI SDK with a `"provider/model"` string, plus a `stub` provider
 * (LLM_PROVIDER=stub) that is deterministic and makes NO network call — so the
 * whole agent-chat stack is testable offline. Status stays honest: no
 * AI_GATEWAY_API_KEY ⇒ not_configured, never a fake "connected".
 */
import { z } from 'zod';
import { CRED_FILES, resolveCred } from '@/lib/creds';
import type { ConnectorStatus } from '@/lib/connectors/types';
import { filmingMode } from '@/lib/paths';

export type LlmRole = 'system' | 'user' | 'assistant' | 'tool';
export type LlmMessage = { role: LlmRole; content: string };

export type LlmToolSpec = {
  name: string;
  description: string;
  parameters: z.ZodTypeAny;
  execute: (args: Record<string, unknown>) => Promise<unknown>;
};

export type LlmToolCall = { name: string; args: unknown; result: unknown };

export type LlmChatRequest = {
  system?: string;
  messages: LlmMessage[];
  tools?: LlmToolSpec[];
  model?: string;
};

export type LlmChatResult = { text: string; toolCalls: LlmToolCall[] };

export interface LlmProvider {
  name: string;
  chat(req: LlmChatRequest): Promise<LlmChatResult>;
}

const GATEWAY_KEY = 'AI_GATEWAY_API_KEY';
const DEFAULT_MODEL = process.env.LLM_MODEL ?? 'anthropic/claude-sonnet-5';
/** The gateway model an agent with no stored model id runs on (the failover select's default, F9). */
export const LLM_DEFAULT_MODEL = DEFAULT_MODEL;

/** process.env first (Next auto-loads .env.local), then the operator's cred files. */
function resolveGatewayKey(): string | undefined {
  return resolveCred(GATEWAY_KEY, [CRED_FILES.agentsEnv, CRED_FILES.socialMedia]);
}

/** Stub trigger: a user message containing `use-tool:<name>` fires that tool. */
const STUB_TRIGGER = /use-tool:(\S+)/;

export const stubLlmProvider: LlmProvider = {
  name: 'stub',
  async chat(req) {
    const lastUser = [...req.messages].reverse().find((m) => m.role === 'user');
    const text = lastUser ? `stub-reply: ${lastUser.content}` : 'stub-reply';
    const toolCalls: LlmToolCall[] = [];
    const trigger = lastUser?.content.match(STUB_TRIGGER);
    if (trigger && req.tools) {
      const spec = req.tools.find((t) => t.name === trigger[1]);
      if (spec) {
        const args: Record<string, unknown> = {};
        const result = await spec.execute(args);
        toolCalls.push({ name: spec.name, args, result });
      }
    }
    return { text, toolCalls };
  },
};

export function createGatewayProvider(model: string = DEFAULT_MODEL): LlmProvider {
  return {
    name: 'gateway',
    async chat(req) {
      // Fail fast with an honest message instead of letting the SDK hang —
      // and hydrate process.env from the operator's cred files so a key that
      // exists outside .env.local still works.
      const key = resolveGatewayKey();
      if (!key) {
        throw new Error('AI_GATEWAY_API_KEY is not set — add it to .env.local to enable agent chat.');
      }
      if (!process.env.AI_GATEWAY_API_KEY) process.env.AI_GATEWAY_API_KEY = key;
      const { generateText, tool, stepCountIs, gateway } = await import('ai');
      const tools = Object.fromEntries(
        (req.tools ?? []).map((t) => [
          t.name,
          tool({ description: t.description, inputSchema: t.parameters, execute: t.execute }),
        ]),
      );
      const messages = req.messages
        .filter((m) => m.role !== 'tool')
        .map((m) => ({ role: m.role as 'system' | 'user' | 'assistant', content: m.content }));

      const result = await generateText({
        model: gateway(req.model ?? model),
        system: req.system,
        messages,
        tools: req.tools?.length ? tools : undefined,
        stopWhen: stepCountIs(6),
      });

      const toolCalls: LlmToolCall[] = [];
      for (const step of result.steps ?? []) {
        const calls = step.toolCalls ?? [];
        const results = step.toolResults ?? [];
        for (const c of calls) {
          // Match the result to its call by id — a failed/missing tool result
          // can leave `toolResults` shorter than `toolCalls`, so positional
          // alignment would attach the wrong output to every later call.
          const hit = results.find((r) => r.toolCallId === c.toolCallId);
          toolCalls.push({ name: c.toolName, args: c.input, result: hit?.output });
        }
      }
      return { text: result.text, toolCalls };
    },
  };
}

/* ── Zen: free AI ───────────────────────────────────────────────────────────
 * Two free brains, both spoken to over the OpenAI-compatible chat API:
 *   - Gemini (Google AI Studio free tier): GEMINI_API_KEY, model GEMINI_MODEL.
 *   - Ollama (models running on this Mac): OLLAMA_URL, model OLLAMA_MODEL or
 *     the first model Ollama has installed.
 * LLM_PROVIDER picks one (gemini | ollama | gateway | stub). Unset, Zen tries
 * every brain that is set up, cheapest-and-smartest first: Gemini, then
 * Ollama, then the paid Gateway — so a Gemini rate limit falls back to the Mac.
 */
const GEMINI_KEY = 'GEMINI_API_KEY';
// Google's own API (not its OpenAI-compatible one): Gemini 3 models need their "thought signatures"
// passed back between tool steps, which @ai-sdk/google does and the generic connector does not.
const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
// Flash Lite first: fast (about a second) and the most generous free tier. Gemini Flash is smarter
// but often answers 503 "high demand" on the free tier, so it is the backup. GEMINI_MODEL overrides.
const DEFAULT_GEMINI_MODEL = 'gemini-flash-lite-latest';
/** The other Gemini tried when the first is busy or fails. */
const BACKUP_GEMINI_MODEL = 'gemini-flash-latest';
const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';

const cred = (name: string) => resolveCred(name, [CRED_FILES.agentsEnv]);
export const geminiKey = () => cred(GEMINI_KEY);
export const geminiModel = () => cred('GEMINI_MODEL') ?? DEFAULT_GEMINI_MODEL;
export const ollamaUrl = () => (cred('OLLAMA_URL') ?? DEFAULT_OLLAMA_URL).replace(/\/+$/, '');

/** Models Ollama has installed (embedding-only models left out), or null when Ollama is not running. */
export async function ollamaModels(fetchImpl: typeof fetch = fetch): Promise<string[] | null> {
  try {
    const res = await fetchImpl(`${ollamaUrl()}/api/tags`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return null;
    const body = (await res.json()) as { models?: { name?: string }[] };
    return (body.models ?? []).map((m) => m.name ?? '').filter((n) => n && !/embed/i.test(n));
  } catch {
    return null;
  }
}

/** The Ollama model Zen uses: OLLAMA_MODEL when set, else the first installed one. */
export async function ollamaModel(fetchImpl: typeof fetch = fetch): Promise<string | null> {
  const chosen = cred('OLLAMA_MODEL');
  if (chosen) return chosen;
  return (await ollamaModels(fetchImpl))?.[0] ?? null;
}

/** The AI SDK loop shared by every non-gateway brain: chat, run tools, return text + calls. */
async function generateWith(model: unknown, req: LlmChatRequest, opts: { maxRetries?: number; timeoutMs?: number } = {}): Promise<LlmChatResult> {
  const { generateText, tool, stepCountIs } = await import('ai');
  const tools = Object.fromEntries((req.tools ?? []).map((t) => [t.name, tool({ description: t.description, inputSchema: t.parameters, execute: t.execute })]));
  const messages = req.messages.filter((m) => m.role !== 'tool').map((m) => ({ role: m.role as 'system' | 'user' | 'assistant', content: m.content }));
  const result = await generateText({
    model: model as Parameters<typeof generateText>[0]['model'],
    system: req.system,
    messages,
    tools: req.tools?.length ? tools : undefined,
    stopWhen: stepCountIs(6),
    ...(opts.maxRetries !== undefined ? { maxRetries: opts.maxRetries } : {}),
    // A slow or overloaded brain must never hang an agent: give up and let the next brain answer.
    abortSignal: AbortSignal.timeout(opts.timeoutMs ?? 120_000),
  });
  const toolCalls: LlmToolCall[] = [];
  for (const step of result.steps ?? []) {
    for (const c of step.toolCalls ?? []) {
      const hit = (step.toolResults ?? []).find((r) => r.toolCallId === c.toolCallId);
      toolCalls.push({ name: c.toolName, args: c.input, result: hit?.output });
    }
  }
  return { text: result.text, toolCalls };
}

async function compatibleModel(name: string, baseURL: string, apiKey: string | undefined, model: string) {
  const { createOpenAICompatible } = await import('@ai-sdk/openai-compatible');
  return createOpenAICompatible({ name, baseURL, apiKey }).chatModel(model);
}

/** retries: how often a refused call (e.g. the free tier's rate limit) is retried; 0 when Ollama stands behind it. */
export function createGeminiProvider(opts: { retries?: number; model?: string; timeoutMs?: number } = {}): LlmProvider {
  return {
    name: (opts.model ?? geminiModel()).includes('lite') ? 'gemini-lite' : 'gemini',
    async chat(req) {
      const key = geminiKey();
      if (!key) throw new Error('No Gemini key yet: get a free one at aistudio.google.com and add it on Connections → Google Gemini.');
      const { createGoogleGenerativeAI } = await import('@ai-sdk/google');
      const google = createGoogleGenerativeAI({ apiKey: key, baseURL: cred('GEMINI_BASE_URL') ?? GEMINI_BASE });
      return generateWith(google(opts.model ?? geminiModel()), req, { maxRetries: opts.retries, timeoutMs: opts.timeoutMs });
    },
  };
}

export function createOllamaProvider(fetchImpl: typeof fetch = fetch): LlmProvider {
  return {
    name: 'ollama',
    async chat(req) {
      const model = await ollamaModel(fetchImpl);
      if (!model) throw new Error('Ollama is not running on this Mac, or has no model installed. Install it from ollama.com and run: ollama pull qwen3:8b');
      return generateWith(await compatibleModel('ollama', `${ollamaUrl()}/v1`, undefined, model), req);
    },
  };
}

/**
 * Try each brain in turn. A brain that fails before running any tool hands the
 * request to the next (Gemini over its free limit → Ollama). Once a tool has
 * run, the error is final: retrying elsewhere could repeat that action.
 */
export function createChainProvider(providers: LlmProvider[]): LlmProvider {
  return {
    name: providers.map((p) => p.name).join(' → '),
    async chat(req) {
      let lastErr: unknown = null;
      for (const p of providers) {
        let toolRan = false;
        const guarded: LlmChatRequest = {
          ...req,
          tools: req.tools?.map((t) => ({ ...t, execute: async (args: Record<string, unknown>) => { toolRan = true; return t.execute(args); } })),
        };
        try {
          return await p.chat(guarded);
        } catch (err) {
          if (toolRan) throw err;
          lastErr = err;
          console.warn(`[ai] ${p.name} failed, trying the next brain: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      throw lastErr instanceof Error ? lastErr : new Error('No AI is set up. Add a free Gemini key or install Ollama (Connections → AI).');
    },
  };
}

export function getLlmProvider(): LlmProvider {
  const name = process.env.LLM_PROVIDER ?? 'auto';
  if (name === 'stub') return stubLlmProvider;
  if (name === 'gateway') return createGatewayProvider();
  if (name === 'gemini') return createGeminiProvider();
  if (name === 'ollama') return createOllamaProvider();
  // auto: every brain that is set up, free first. Ollama always stays in as the
  // free fallback; when it is not running it fails fast with its install hint.
  const chain: LlmProvider[] = [];
  // Gemini gives way at once when refused (free-tier rate limit): Ollama is right behind it.
  if (geminiKey()) {
    chain.push(createGeminiProvider({ retries: 0, timeoutMs: 30_000 }));
    if (geminiModel() !== BACKUP_GEMINI_MODEL) chain.push(createGeminiProvider({ retries: 0, timeoutMs: 30_000, model: BACKUP_GEMINI_MODEL }));
  }
  chain.push(createOllamaProvider());
  if (resolveGatewayKey()) chain.push(createGatewayProvider());
  return chain.length === 1 ? chain[0] : createChainProvider(chain);
}

export function chat(req: LlmChatRequest): Promise<LlmChatResult> {
  return getLlmProvider().chat(req);
}

export async function llmStatus(fetchImpl: typeof fetch = fetch): Promise<ConnectorStatus> {
  const base = { id: 'llm', name: 'AI brain', kind: 'orchestration' } as const;
  if (process.env.LLM_PROVIDER === 'stub') {
    return { ...base, state: 'connected', detail: 'stub provider active (tests)' };
  }
  const brains: string[] = [];
  if (geminiKey()) brains.push(`Gemini ${geminiModel()} (free tier${geminiModel() !== BACKUP_GEMINI_MODEL ? `, ${BACKUP_GEMINI_MODEL} as backup` : ''})`);
  // Demo mode makes no outbound or local network calls (tests/fo-data-routes.test.ts AC-12).
  const ollama = filmingMode() ? null : await ollamaModel(fetchImpl);
  if (ollama) brains.push(`Ollama ${ollama} on this Mac (free)`);
  if (resolveGatewayKey()) brains.push(`Vercel AI Gateway ${DEFAULT_MODEL} (paid)`);
  if (brains.length === 0) {
    return {
      ...base,
      state: 'not_configured',
      detail: 'No AI set up yet. Free options: a Gemini key from aistudio.google.com, or Ollama (ollama.com) running on this Mac.',
    };
  }
  return { ...base, state: 'connected', detail: `${brains.join(' · then ')}` };
}
