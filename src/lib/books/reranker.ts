import type { BookSearchResult } from './searchService';
import { loadPromptSettings } from './promptSettings';
import { getLlmProviderConfig, getLlmTimeoutMs, isLlmProviderEnabled, requestChatCompletion } from './llmProvider';

/**
 * Reranking only reorders results that already exist, and they are returned
 * unchanged on any failure — so a slow model costs the person searching a
 * bounded wait, not the full deadline meant for long generations.
 */
const RERANK_TIMEOUT_MS = 30_000;

export function isLlmRerankerEnabled(): boolean {
  return isLlmProviderEnabled();
}

export async function rerankWithLlm(query: string, results: BookSearchResult[], topN = 50): Promise<BookSearchResult[]> {
  const config = getLlmProviderConfig();
  if (!config) return results;
  if (results.length <= 5) return results;

  const slice = results.slice(0, topN);
  const items = slice.map(result => ({
    id: result.id,
    title: result.title || result.filename,
    author: result.author,
    snippet: (result.description || result.extractedText || '').slice(0, 240),
  }));

  let response: Response;
  try {
    response = await requestChatCompletion({
      messages: [
        { role: 'system', content: loadPromptSettings().reranker.system },
        { role: 'user', content: buildRerankPrompt(query, items) },
      ],
      temperature: 0.1,
      responseFormat: { type: 'json_object' },
      timeoutMs: Math.min(getLlmTimeoutMs(), RERANK_TIMEOUT_MS),
    }, config);
  } catch {
    return results;
  }
  if (!response.ok) return results;
  const data = await response.json().catch(() => null) as { choices?: Array<{ message?: { content?: string } }> } | null;
  const content = data?.choices?.[0]?.message?.content;
  if (!content) return results;

  let parsed: { scores?: Array<{ id: number; score: number }> };
  try {
    parsed = JSON.parse(content) as { scores?: Array<{ id: number; score: number }> };
  } catch {
    return results;
  }
  const scoreMap = new Map<number, number>();
  for (const entry of parsed.scores ?? []) {
    if (typeof entry?.id === 'number' && typeof entry?.score === 'number' && Number.isFinite(entry.score)) {
      scoreMap.set(entry.id, Math.max(0, Math.min(1, entry.score)));
    }
  }
  if (scoreMap.size === 0) return results;

  const reranked = results.map(result => {
    const llmScore = scoreMap.get(result.id);
    if (llmScore === undefined) return result;
    const blended = result.combinedScore * 0.6 + llmScore * 0.4;
    return {
      ...result,
      combinedScore: Math.round(blended * 1000) / 1000,
      matchReason: [...new Set([...result.matchReason, 'llm-rerank'])],
    };
  });
  reranked.sort((a, b) => b.combinedScore - a.combinedScore);
  return reranked;
}

function buildRerankPrompt(query: string, items: Array<{ id: number; title: string; author: string; snippet: string }>): string {
  const bookLines = items.map(item => `- id=${item.id} | ${item.title} — ${item.author || 'автор не указан'}${item.snippet ? ` | ${item.snippet}` : ''}`).join('\n');
  const template = loadPromptSettings().reranker.user;
  return template.replace('{{query}}', query).replace('{{books}}', bookLines);
}
