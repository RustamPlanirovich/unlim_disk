import type { BookSearchResult } from './searchService';

export function isLlmRerankerEnabled(): boolean {
  return Boolean(process.env['DEEPSEEK_API_KEY']);
}

export async function rerankWithLlm(query: string, results: BookSearchResult[], topN = 50): Promise<BookSearchResult[]> {
  const apiKey = process.env['DEEPSEEK_API_KEY'];
  if (!apiKey) return results;
  if (results.length <= 5) return results;

  const slice = results.slice(0, topN);
  const items = slice.map(result => ({
    id: result.id,
    title: result.title || result.filename,
    author: result.author,
    snippet: (result.description || result.extractedText || '').slice(0, 240),
  }));

  const model = process.env['DEEPSEEK_MODEL'] || 'deepseek-chat';
  let response: Response;
  try {
    response = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: 'Ты переоцениваешь релевантность книг по запросу. Возвращаешь только JSON.' },
          { role: 'user', content: buildRerankPrompt(query, items) },
        ],
        temperature: 0.1,
        response_format: { type: 'json_object' },
      }),
    });
  } catch {
    return results;
  }
  if (!response.ok) return results;
  const data = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
  const content = data.choices?.[0]?.message?.content;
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
  return [
    `Запрос: ${query}`,
    'Оцени каждую книгу от 0 до 1 по релевантности запросу. 0 = не подходит, 1 = идеально.',
    'Верни JSON: { "scores": [{ "id": <number>, "score": <number 0..1> }, ...] }',
    'Книги:',
    ...items.map(item => `- id=${item.id} | ${item.title} — ${item.author || 'автор не указан'}${item.snippet ? ` | ${item.snippet}` : ''}`),
  ].join('\n');
}
