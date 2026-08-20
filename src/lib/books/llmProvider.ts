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
  signal?: AbortSignal;
}

export const MISSING_LLM_KEY_MESSAGE = 'LLM API key is not configured (set OPENROUTER_API_KEY)';

const OPENROUTER_DEFAULT_BASE_URL = 'https://openrouter.ai/api/v1';
const OPENROUTER_DEFAULT_MODEL = 'deepseek/deepseek-chat';
const DEEPSEEK_DEFAULT_BASE_URL = 'https://api.deepseek.com';
const DEEPSEEK_DEFAULT_MODEL = 'deepseek-chat';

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

  const init: RequestInit = {
    method: 'POST',
    headers: config.headers,
    body: JSON.stringify(body),
  };
  if (request.signal) init.signal = request.signal;

  return fetch(config.url, init);
}

/**
 * The JSON object an LLM answered with.
 *
 * `response_format: json_object` is a request, not a guarantee: answers still
 * arrive wrapped in ```json fences or with a sentence in front of them, so the
 * object is cut out of the text when a straight parse fails.
 */
export function parseLlmJsonObject(value: string): Record<string, unknown> {
  const trimmed = value.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const candidate = fenced?.[1]?.trim() || trimmed;
  try {
    return JSON.parse(candidate) as Record<string, unknown>;
  } catch {}
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) throw new Error('LLM returned no JSON');
  return JSON.parse(candidate.slice(start, end + 1)) as Record<string, unknown>;
}

export function extractChatCompletionContent(data: unknown): string | null {
  const content = (data as { choices?: Array<{ message?: { content?: string } }> } | null)
    ?.choices?.[0]?.message?.content;
  return typeof content === 'string' && content ? content : null;
}

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '');
}
