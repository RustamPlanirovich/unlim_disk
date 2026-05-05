import crypto from 'crypto';

export interface EmbeddingRequest {
  id: number;
  title: string;
  author: string;
  year: string;
  category: string;
  tags: string[];
  description: string;
  path: string;
  extractedText: string;
}

export interface EmbeddingResult {
  model: string;
  dimensions: number;
  vector: Float32Array;
  contentHash: string;
}

export interface EmbeddingProvider {
  createEmbedding(input: EmbeddingRequest): Promise<EmbeddingResult | null>;
}

export interface EmbeddingProviderConfig {
  enabled: boolean;
  mode: 'disabled' | 'hash' | 'remote';
  model: string;
  dimensions: number | null;
}

const HASH_EMBEDDING_DIMENSIONS = 384;
const HASH_EMBEDDING_MODEL = 'local-hash-v1';

export function buildEmbeddingContent(input: EmbeddingRequest, maxLength = 6000): string {
  const parts = [
    ['Название', input.title || input.path.split('/').pop() || ''],
    ['Автор', input.author],
    ['Год', input.year],
    ['Категория', input.category],
    ['Теги', input.tags.join(', ')],
    ['Описание', input.description],
    ['Фрагмент', input.extractedText],
    ['Путь', input.path],
  ];

  let content = parts
    .filter(([, value]) => value)
    .map(([label, value]) => `${label}: ${value}`)
    .join('\n');

  if (content.length > maxLength) content = content.slice(0, maxLength);
  return content;
}

export function contentHash(content: string): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

export function float32ArrayToBuffer(vector: Float32Array): Buffer {
  return Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength);
}

export function bufferToFloat32Array(buffer: Buffer): Float32Array {
  return new Float32Array(buffer.buffer, buffer.byteOffset, Math.floor(buffer.byteLength / 4));
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  const length = Math.min(a.length, b.length);
  if (length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < length; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    dot += av * bv;
    normA += av * av;
    normB += bv * bv;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export function createEmbeddingProvider(): EmbeddingProvider {
  const config = getEmbeddingProviderConfig();
  if (config.mode === 'hash') {
    return {
      async createEmbedding(input) {
        const content = buildEmbeddingContent(input);
        return {
          model: config.model,
          dimensions: config.dimensions || HASH_EMBEDDING_DIMENSIONS,
          vector: createHashEmbedding(content, HASH_EMBEDDING_DIMENSIONS),
          contentHash: contentHash(content),
        };
      },
    };
  }

  if (config.mode === 'remote') {
    return {
      async createEmbedding(input) {
        const content = buildEmbeddingContent(input);
        const response = await fetch(process.env['BOOK_EMBEDDINGS_API_URL'] || '', {
          method: 'POST',
          headers: buildEmbeddingHeaders(),
          body: JSON.stringify({ model: config.model, input: content }),
        });
        if (!response.ok) {
          const details = await response.text().catch(() => '');
          throw new Error(`Embedding request failed: ${response.status} ${details.slice(0, 240)}`);
        }
        const data = await response.json();
        const vector = parseEmbeddingVector(data);
        return {
          model: config.model,
          dimensions: vector.length,
          vector,
          contentHash: contentHash(content),
        };
      },
    };
  }

  return {
    async createEmbedding() {
      return null;
    },
  };
}

export function getEmbeddingProviderConfig(): EmbeddingProviderConfig {
  if (process.env['BOOK_EMBEDDINGS_MODE'] === 'hash') {
    return {
      enabled: true,
      mode: 'hash',
      model: HASH_EMBEDDING_MODEL,
      dimensions: HASH_EMBEDDING_DIMENSIONS,
    };
  }

  const apiUrl = process.env['BOOK_EMBEDDINGS_API_URL'];
  const model = process.env['BOOK_EMBEDDINGS_MODEL'];
  if (apiUrl && model) {
    return {
      enabled: true,
      mode: 'remote',
      model,
      dimensions: null,
    };
  }

  return {
    enabled: false,
    mode: 'disabled',
    model: '',
    dimensions: null,
  };
}

export function isEmbeddingProviderEnabled(): boolean {
  return getEmbeddingProviderConfig().enabled;
}

function buildEmbeddingHeaders(): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const apiKey = process.env['BOOK_EMBEDDINGS_API_KEY'];
  if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;
  return headers;
}

function parseEmbeddingVector(data: any): Float32Array {
  const raw = data?.data?.[0]?.embedding ?? data?.embedding;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('Embedding response did not contain a vector');
  }
  const vector = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    const value = Number(raw[i]);
    if (!Number.isFinite(value)) throw new Error('Embedding response contained a non-numeric value');
    vector[i] = value;
  }
  return vector;
}

function createHashEmbedding(content: string, dimensions: number): Float32Array {
  const vector = new Float32Array(dimensions);
  const tokens = content
    .normalize('NFKD')
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) || [];

  for (const token of tokens) {
    const hash = crypto.createHash('sha256').update(token).digest();
    const index = hash.readUInt32BE(0) % dimensions;
    const sign = hash[4] && hash[4] % 2 === 0 ? 1 : -1;
    vector[index] = (vector[index] ?? 0) + sign;
  }

  let norm = 0;
  for (let i = 0; i < vector.length; i++) norm += (vector[i] ?? 0) ** 2;
  if (norm === 0) return vector;
  const scale = 1 / Math.sqrt(norm);
  for (let i = 0; i < vector.length; i++) vector[i] = (vector[i] ?? 0) * scale;
  return vector;
}
