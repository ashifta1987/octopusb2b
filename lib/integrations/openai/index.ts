/**
 * OpenAI adapter (Chat Completions, JSON-schema output, optional images for vision). CLAUDE.md:
 *  - rule 1: the partner is named only in lib/integrations/openai/;
 *  - rule 2: credentials are passed in by the caller (see credentials.ts); this file never reads process.env;
 *  - rule 4: every call reports endpoint / status / duration through `onCall` so the caller writes integration_logs.
 * No content is logged here.
 */
export type ContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string; detail?: 'low' | 'high' | 'auto' } };
export type CallInfo = { endpoint: string; status: number; durationMs: number; model: string; summary: string };

export class OpenAiError extends Error {
  constructor(public code: 'NO_KEY' | 'HTTP' | 'BAD_RESPONSE' | 'NETWORK', message: string, public status?: number) {
    super(message);
  }
}

const ENDPOINT = 'https://api.openai.com/v1/chat/completions';

export class OpenAiAdapter {
  constructor(private opts: { apiKey: string; model: string; onCall?: (c: CallInfo) => void | Promise<void>; fetchImpl?: typeof fetch; timeoutMs?: number }) {
    if (!opts.apiKey) throw new OpenAiError('NO_KEY', 'The AI connection has no API key on the server.');
  }

  /** One structured completion. Returns the parsed JSON and the exact model version that answered. */
  async jsonCompletion<T>(p: { system: string; user: ContentPart[]; schemaName: string; schema: Record<string, unknown> }): Promise<{ data: T; modelVersion: string }> {
    const f = this.opts.fetchImpl ?? fetch;
    const started = Date.now();
    let status = 0;
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), this.opts.timeoutMs ?? 60_000);
      const res = await f(ENDPOINT, {
        method: 'POST',
        signal: ctl.signal,
        headers: { authorization: `Bearer ${this.opts.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: this.opts.model,
          temperature: 0,
          messages: [{ role: 'system', content: p.system }, { role: 'user', content: p.user }],
          response_format: { type: 'json_schema', json_schema: { name: p.schemaName, strict: true, schema: p.schema } },
        }),
      }).finally(() => clearTimeout(t));
      status = res.status;
      const json = (await res.json().catch(() => null)) as { model?: string; choices?: { message?: { content?: string } }[]; error?: { message?: string } } | null;
      if (!res.ok) throw new OpenAiError('HTTP', `The AI service answered ${res.status}: ${json?.error?.message ?? 'no detail'}`, res.status);
      const content = json?.choices?.[0]?.message?.content;
      if (!content) throw new OpenAiError('BAD_RESPONSE', 'The AI service returned no content.');
      let data: T;
      try { data = JSON.parse(content) as T; } catch { throw new OpenAiError('BAD_RESPONSE', 'The AI service returned text that is not JSON.'); }
      return { data, modelVersion: json?.model ?? this.opts.model };
    } catch (e) {
      if (e instanceof OpenAiError) throw e;
      throw new OpenAiError('NETWORK', `Could not reach the AI service: ${(e as Error).message}`);
    } finally {
      await this.opts.onCall?.({ endpoint: `${ENDPOINT}#${this.opts.model}`, status, durationMs: Date.now() - started, model: this.opts.model, summary: `OpenAI ${p.schemaName} → ${status}` });
    }
  }
}
