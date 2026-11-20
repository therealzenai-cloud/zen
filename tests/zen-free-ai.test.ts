import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { z } from 'zod';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { createChainProvider, createGeminiProvider, createOllamaProvider, getLlmProvider, llmStatus, ollamaModel, type LlmProvider } from '@/lib/connectors/llm';

/**
 * Zen's free AI brains (lib/connectors/llm.ts): Gemini's free tier and Ollama
 * on this Mac, both over the OpenAI-compatible chat API. A fake server stands
 * in for both, so the real AI SDK request/tool loop runs without the network.
 */

type Seen = { path: string; auth: string | undefined; body: { model?: string; messages?: unknown[]; tools?: unknown[] } };
const seen: Seen[] = [];
let mode: 'tool-then-text' | 'rate-limited' | 'main-busy' = 'tool-then-text';

const completion = (message: Record<string, unknown>, finish: string) => ({
  id: 'cmpl-1', object: 'chat.completion', created: 1, model: 'fake',
  choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason: finish }],
  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
});

const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.url === '/api/tags') return json(200, { models: [{ name: 'nomic-embed-text:latest' }, { name: 'qwen3:8b' }] });
    const native = req.url?.match(/^\/gemini\/models\/([^:]+):generateContent/);
    if (native) {
      const body = JSON.parse(raw || '{}');
      seen.push({ path: req.url!, auth: req.headers['x-goog-api-key'] as string | undefined, body: { ...body, model: native[1] } });
      if (mode === 'rate-limited' || (mode === 'main-busy' && native[1] === 'gemini-flash-lite-latest')) return json(mode === 'rate-limited' ? 429 : 503, { error: { code: 503, message: 'This model is currently experiencing high demand.', status: 'UNAVAILABLE' } });
      const answered = (body.contents ?? []).some((c: { parts?: { functionResponse?: unknown }[] }) => (c.parts ?? []).some((p) => p.functionResponse));
      const usage = { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 };
      if (body.tools?.length && !answered) return json(200, { candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'lookupDeal', args: { id: 'd-1' } }, thoughtSignature: 'sig-1' }] }, finishReason: 'STOP' }], usageMetadata: usage });
      return json(200, { candidates: [{ content: { role: 'model', parts: [{ text: 'Deal d-1 is worth $500.' }] }, finishReason: 'STOP' }], usageMetadata: usage });
    }
    if (req.url?.endsWith('/chat/completions')) {
      const body = JSON.parse(raw || '{}');
      seen.push({ path: req.url, auth: req.headers.authorization, body });
      const hasToolResult = (body.messages ?? []).some((m: { role: string }) => m.role === 'tool');
      if (body.tools?.length && !hasToolResult) {
        return json(200, completion({ content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'lookupDeal', arguments: '{"id":"d-1"}' } }] }, 'tool_calls'));
      }
      return json(200, completion({ content: 'Deal d-1 is worth $500.' }, 'stop'));
    }
    json(404, {});
  });
});

let base = '';
const ENV = ['OLLAMA_URL', 'OLLAMA_MODEL', 'GEMINI_API_KEY', 'GEMINI_BASE_URL', 'GEMINI_MODEL', 'LLM_PROVIDER', 'AI_GATEWAY_API_KEY'] as const;
const saved: Record<string, string | undefined> = {};

beforeAll(async () => {
  for (const k of ENV) saved[k] = process.env[k];
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  for (const k of ENV) (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]));
  return new Promise<void>((r) => server.close(() => r()));
});
afterEach(() => {
  seen.length = 0;
  mode = 'tool-then-text';
  for (const k of ENV) delete process.env[k];
});

const toolCalls: unknown[] = [];
const request = () => ({
  system: 'You are the Sales agent.',
  messages: [{ role: 'user' as const, content: 'How much is deal d-1 worth?' }],
  tools: [{ name: 'lookupDeal', description: 'Look up a deal', parameters: z.object({ id: z.string() }), execute: async (args: Record<string, unknown>) => { toolCalls.push(args); return { value: 500 }; } }],
});

describe('Ollama (free, on this Mac)', () => {
  test('picks the first installed chat model, runs tools, and answers', async () => {
    process.env.OLLAMA_URL = base;
    expect(await ollamaModel()).toBe('qwen3:8b');
    toolCalls.length = 0;
    const out = await createOllamaProvider().chat(request());
    expect(out.text).toBe('Deal d-1 is worth $500.');
    expect(out.toolCalls).toEqual([{ name: 'lookupDeal', args: { id: 'd-1' }, result: { value: 500 } }]);
    expect(toolCalls).toEqual([{ id: 'd-1' }]);
    expect(seen[0].path).toBe('/v1/chat/completions');
    expect(seen[0].body.model).toBe('qwen3:8b');
  });

  test('not running: a plain install hint', async () => {
    process.env.OLLAMA_URL = 'http://127.0.0.1:9';
    await expect(createOllamaProvider().chat(request())).rejects.toThrow(/ollama\.com/);
  });
});

describe('Gemini (free tier)', () => {
  test('sends the key and the default model', async () => {
    process.env.GEMINI_API_KEY = 'test-gemini-key';
    process.env.GEMINI_BASE_URL = `${base}/gemini`;
    const out = await createGeminiProvider().chat(request());
    expect(out.text).toBe('Deal d-1 is worth $500.');
    expect(seen[0].auth).toBe('test-gemini-key');
    expect(seen[0].body.model).toBe('gemini-flash-lite-latest');
    // Gemini 3 needs its thought signature handed back with the tool result
    expect(JSON.stringify(seen[1].body)).toContain('sig-1');
  });

  test('no key: says where to get a free one', async () => {
    await expect(createGeminiProvider().chat(request())).rejects.toThrow(/aistudio\.google\.com/);
  });
});

describe('choosing a brain', () => {
  test('auto: Gemini first, and a Gemini rate limit falls back to Ollama', async () => {
    process.env.GEMINI_API_KEY = 'test-gemini-key';
    process.env.GEMINI_BASE_URL = `${base}/gemini`;
    process.env.OLLAMA_URL = base;
    mode = 'rate-limited';
    const p = getLlmProvider();
    expect(p.name).toBe('gemini-lite → gemini → ollama');
    const out = await p.chat(request());
    expect(out.text).toBe('Deal d-1 is worth $500.');
    expect(seen.some((s) => s.path.startsWith('/gemini'))).toBe(true);
    expect(seen.some((s) => s.path === '/v1/chat/completions')).toBe(true);
  });

  test('auto: an overloaded Flash Lite hands over to Gemini Flash before Ollama', async () => {
    process.env.GEMINI_API_KEY = 'test-gemini-key';
    process.env.GEMINI_BASE_URL = `${base}/gemini`;
    process.env.OLLAMA_URL = base;
    mode = 'main-busy';
    const out = await getLlmProvider().chat(request());
    expect(out.text).toBe('Deal d-1 is worth $500.');
    expect(seen.map((x) => x.body.model)).toContain('gemini-flash-latest');
    expect(seen.some((x) => x.path === '/v1/chat/completions')).toBe(false);
  });

  test('a brain that already ran a tool does not hand over (no repeated actions)', async () => {
    let ran = 0;
    const failsAfterTool: LlmProvider = { name: 'a', chat: async (req) => { await req.tools![0].execute({ id: 'x' }); throw new Error('broke mid-way'); } };
    const second: LlmProvider = { name: 'b', chat: async () => { ran++; return { text: 'b', toolCalls: [] }; } };
    await expect(createChainProvider([failsAfterTool, second]).chat(request())).rejects.toThrow('broke mid-way');
    expect(ran).toBe(0);
  });

  test('LLM_PROVIDER pins one brain; no key and no Ollama means Ollama alone with its hint', () => {
    process.env.LLM_PROVIDER = 'ollama';
    expect(getLlmProvider().name).toBe('ollama');
    delete process.env.LLM_PROVIDER;
    expect(getLlmProvider().name).toBe('ollama');
  });
});

describe('status', () => {
  test('honest: not set up, then connected with the brains in order', async () => {
    process.env.OLLAMA_URL = 'http://127.0.0.1:9';
    expect((await llmStatus()).state).toBe('not_configured');
    process.env.OLLAMA_URL = base;
    process.env.GEMINI_API_KEY = 'k';
    const s = await llmStatus();
    expect(s.state).toBe('connected');
    expect(s.detail).toBe('Gemini gemini-flash-lite-latest (free tier, gemini-flash-latest as backup) · then Ollama qwen3:8b on this Mac (free)');
  });
});
