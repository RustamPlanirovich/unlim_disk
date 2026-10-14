import { fetchWithDeadline, readTimeoutMs } from './providerFetch';

export type LlmProviderName = 'openrouter' | 'deepseek';

export interface LlmProviderConfig {
  provider: LlmProviderName;
  label: string;
  apiKey: string;
  url: string;
  model: string;
  headers: Record<string, string>;
}

export interface ChatCompletionRequest {
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  temperature?: number;
  responseFormat?: { type: 'json_object' };
  /** The caller's own cancellation. The deadline below applies on top of it. */
  signal?: AbortSignal;
  /** Overrides LLM_REQUEST_TIMEOUT_MS for this one call. */
  timeoutMs?: number;
}

export const MISSING_LLM_KEY_MESSAGE = 'LLM API key is not configured (set OPENROUTER_API_KEY)';

const OPENROUTER_DEFAULT_BASE_URL = 'https://openrouter.ai/api/v1';
const OPENROUTER_DEFAULT_MODEL = 'deepseek/deepseek-chat';
const DEEPSEEK_DEFAULT_BASE_URL = 'https://api.deepseek.com';
const DEEPSEEK_DEFAULT_MODEL = 'deepseek-chat';

/**
 * How long one chat completion may take, headers and body together.
 *
 * Generous on purpose: a collection over a 180-book shortlist is a long answer
 * from a slow model, and cutting it off wastes the call that was already paid
 * for. The point is a ceiling, not a tight budget — before it existed, a stalled
 * provider held the index worker or a user's request open indefinitely.
 */
const DEFAULT_LLM_TIMEOUT_MS = 120_000;

export function getLlmTimeoutMs(): number {
  return readTimeoutMs(process.env['LLM_REQUEST_TIMEOUT_MS'], DEFAULT_LLM_TIMEOUT_MS);
}

/**
 * Every configured chat provider's key, with the one origin it belongs to.
 *
 * In the same order `getLlmProviderConfig` prefers them. Used by whoever wants
 * to reuse a provider key for a different endpoint and has to prove first that
 * the endpoint is that provider's own.
 */
export function listLlmProviderCredentials(): Array<{ label: string; origin: string; apiKey: string }> {
  const credentials: Array<{ label: string; origin: string; apiKey: string }> = [];
  const providers = [
    { label: 'OpenRouter', key: 'OPENROUTER_API_KEY', baseUrl: 'OPENROUTER_BASE_URL', fallbackUrl: OPENROUTER_DEFAULT_BASE_URL },
    { label: 'DeepSeek', key: 'DEEPSEEK_API_KEY', baseUrl: 'DEEPSEEK_BASE_URL', fallbackUrl: DEEPSEEK_DEFAULT_BASE_URL },
  ];
  for (const provider of providers) {
    const apiKey = nonEmptyEnv(provider.key);
    const origin = originOf(nonEmptyEnv(provider.baseUrl) ?? provider.fallbackUrl);
    if (apiKey !== null && origin !== null) credentials.push({ label: provider.label, origin, apiKey });
  }
  return credentials;
}

/** An unset and an empty variable mean the same thing: not configured. */
function nonEmptyEnv(name: string): string | null {
  const value = process.env[name];
  return value !== undefined && value !== '' ? value : null;
}

/** `scheme://host[:port]` of a URL, or null when it does not parse. */
export function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

export function getLlmProviderConfig(): LlmProviderConfig | null {
  const openRouterKey = process.env['OPENROUTER_API_KEY'];
  if (openRouterKey) {
    const baseUrl = trimTrailingSlash(process.env['OPENROUTER_BASE_URL'] || OPENROUTER_DEFAULT_BASE_URL);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${openRouterKey}`,
    };
    const siteUrl = process.env['OPENROUTER_SITE_URL'];
    if (siteUrl) headers['HTTP-Referer'] = siteUrl;
    const appName = process.env['OPENROUTER_APP_NAME'];
    if (appName) headers['X-Title'] = appName;
    return {
      provider: 'openrouter',
      label: 'OpenRouter',
      apiKey: openRouterKey,
      url: `${baseUrl}/chat/completions`,
      model: process.env['OPENROUTER_MODEL'] || OPENROUTER_DEFAULT_MODEL,
      headers,
    };
  }

  const deepSeekKey = process.env['DEEPSEEK_API_KEY'];
  if (deepSeekKey) {
    const baseUrl = trimTrailingSlash(process.env['DEEPSEEK_BASE_URL'] || DEEPSEEK_DEFAULT_BASE_URL);
    return {
      provider: 'deepseek',
      label: 'DeepSeek',
      apiKey: deepSeekKey,
      url: `${baseUrl}/chat/completions`,
      model: process.env['DEEPSEEK_MODEL'] || DEEPSEEK_DEFAULT_MODEL,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${deepSeekKey}`,
      },
    };
  }

  return null;
}

export function isLlmProviderEnabled(): boolean {
  return getLlmProviderConfig() !== null;
}

export function getLlmApiKey(): string | null {
  return getLlmProviderConfig()?.apiKey ?? null;
}

export async function requestChatCompletion(
  request: ChatCompletionRequest,
  config: LlmProviderConfig | null = getLlmProviderConfig(),
): Promise<Response> {
  if (!config) throw new Error(MISSING_LLM_KEY_MESSAGE);

  const body: Record<string, unknown> = {
    model: config.model,
    messages: request.messages,
  };
  if (request.temperature !== undefined) body['temperature'] = request.temperature;
  if (request.responseFormat) body['response_format'] = request.responseFormat;

  // Callers used to be on their own for a timeout, and four of them — the
  // index worker's metadata pass, user-triggered collections, query expansion
  // and reranking — had none. The deadline lives here now and also covers the
  // body, which callers read after this returns.
  return fetchWithDeadline(config.url, {
    method: 'POST',
    headers: config.headers,
    body: JSON.stringify(body),
  }, {
    label: config.label,
    timeoutMs: request.timeoutMs ?? getLlmTimeoutMs(),
    ...(request.signal ? { signal: request.signal } : {}),
  });
}

/**
 * The JSON object an LLM answered with.
 *
 * `response_format: json_object` is a request, not a guarantee: answers still
 * arrive wrapped in ```json fences or with a sentence in front of them, so the
 * object is cut out of the text when a straight parse fails.
 *
 * The one parser for every LLM answer; there used to be four copies, one of
 * which blamed "DeepSeek" for whatever provider was actually configured.
 * `label` names the provider in the error for the same reason.
 */
export function parseLlmJsonObject(value: string, label = 'LLM'): Record<string, unknown> {
  const trimmed = value.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const candidate = fenced?.[1]?.trim() || trimmed;
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start === -1 || end === -1 || end <= start) throw new Error(`${label} returned no JSON`);
    parsed = JSON.parse(candidate.slice(start, end + 1));
  }
  // `null`, a bare string or an array parse fine and then fail on the first
  // field read with a TypeError that says nothing about the model.
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${label} returned JSON that is not an object`);
  }
  return parsed as Record<string, unknown>;
}

export function extractChatCompletionContent(data: unknown): string | null {
  const content = (data as { choices?: Array<{ message?: { content?: string } }> } | null)
    ?.choices?.[0]?.message?.content;
  return typeof content === 'string' && content ? content : null;
}

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '');
}
