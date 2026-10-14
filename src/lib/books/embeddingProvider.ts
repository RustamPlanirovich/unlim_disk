import crypto from 'crypto';
import { createLogger } from '@/lib/logger';
import { listLlmProviderCredentials, originOf } from './llmProvider';
import { fetchWithDeadline, readTimeoutMs } from './providerFetch';

const logger = createLogger('embedding-provider');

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
  createEmbeddings(inputs: EmbeddingRequest[]): Promise<Array<EmbeddingResult | null>>;
  maxBatchSize: number;
}

export interface EmbeddingProviderConfig {
  enabled: boolean;
  mode: 'disabled' | 'hash' | 'remote';
  model: string;
  dimensions: number | null;
}

const HASH_EMBEDDING_DIMENSIONS = 384;
const HASH_EMBEDDING_MODEL = 'local-hash-v1';
/** One embeddings request, headers and body together; a batch is one request. */
const DEFAULT_EMBEDDING_TIMEOUT_MS = 60_000;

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
    const dimensions = config.dimensions || HASH_EMBEDDING_DIMENSIONS;
    const createOne = async (input: EmbeddingRequest): Promise<EmbeddingResult> => {
      const content = buildEmbeddingContent(input);
      return {
        model: config.model,
        dimensions,
        vector: createHashEmbedding(content, dimensions),
        contentHash: contentHash(content),
      };
    };
    return {
      maxBatchSize: 256,
      async createEmbedding(input) {
        return createOne(input);
      },
      async createEmbeddings(inputs) {
        return Promise.all(inputs.map(createOne));
      },
    };
  }

  if (config.mode === 'remote') {
    const apiUrl = process.env['BOOK_EMBEDDINGS_API_URL'] || '';
    const batchSize = parsePositiveInt(process.env['BOOK_EMBEDDINGS_BATCH_SIZE'], 64);
    const timeoutMs = readTimeoutMs(process.env['BOOK_EMBEDDINGS_TIMEOUT_MS'], DEFAULT_EMBEDDING_TIMEOUT_MS);
    const callApi = async (contents: string[]): Promise<Float32Array[]> => {
      const apiKey = resolveEmbeddingApiKey(apiUrl);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiKey !== null) headers['Authorization'] = `Bearer ${apiKey}`;
      // The old timer was cleared once the headers arrived, so a body that
      // stalled mid-stream hung the index worker; the deadline covers both.
      const response = await fetchWithDeadline(apiUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: config.model,
          input: contents,
          ...(config.dimensions !== null ? { dimensions: config.dimensions } : {}),
        }),
      }, { label: 'Embedding API', timeoutMs });
      if (!response.ok) {
        const details = await response.text().catch(() => '');
        const hint = apiKey === null && (response.status === 401 || response.status === 403)
          ? ` (BOOK_EMBEDDINGS_API_KEY is not set, and OpenRouter/DeepSeek keys are not sent to ${originOf(apiUrl) ?? apiUrl})`
          : '';
        throw new Error(`Embedding request failed: ${response.status}${hint} ${details.slice(0, 240)}`);
      }
      const data = await response.json();
      return parseEmbeddingVectors(data, contents.length);
    };
    return {
      maxBatchSize: batchSize,
      async createEmbedding(input) {
        const content = buildEmbeddingContent(input);
        const [vector] = await callApi([content]);
        if (!vector) throw new Error('Embedding response did not contain a vector');
        return {
          model: config.model,
          dimensions: vector.length,
          vector,
          contentHash: contentHash(content),
        };
      },
      async createEmbeddings(inputs) {
        if (inputs.length === 0) return [];
        const contents = inputs.map(input => buildEmbeddingContent(input));
        const vectors = await callApi(contents);
        return contents.map((content, index) => {
          const vector = vectors[index];
          if (!vector) return null;
          return {
            model: config.model,
            dimensions: vector.length,
            vector,
            contentHash: contentHash(content),
          };
        });
      },
    };
  }

  return {
    maxBatchSize: 1,
    async createEmbedding() {
      return null;
    },
    async createEmbeddings(inputs) {
      return inputs.map(() => null);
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
      // Pinned rather than inferred from whatever the API returns: the vector
      // column has one fixed width, and a model quietly answering in a
      // different size would poison the index instead of failing loudly.
      dimensions: parseOptionalPositiveInt(process.env['BOOK_EMBEDDINGS_DIMENSIONS']),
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

let warnedAboutWithheldKey = false;

/**
 * The bearer token for BOOK_EMBEDDINGS_API_URL, or null to send none.
 *
 * A dedicated BOOK_EMBEDDINGS_API_KEY always wins. Without one, the chat
 * provider's key used to go to whatever host the embeddings URL named — point
 * it at a self-hosted model or a different vendor and the OpenRouter key went
 * along to a third party. A provider key is now reused only when the URL is on
 * that provider's own origin (scheme, host and port, so not over plain http
 * either). Anywhere else no key is sent: a keyless local embedding server keeps
 * working, and one that wants a key answers 401, which the caller turns into
 * an error naming the missing variable.
 */
export function resolveEmbeddingApiKey(apiUrl: string): string | null {
  const dedicated = process.env['BOOK_EMBEDDINGS_API_KEY'];
  if (dedicated !== undefined && dedicated !== '') return dedicated;

  const origin = originOf(apiUrl);
  const credentials = listLlmProviderCredentials();
  const match = origin !== null ? credentials.find(credential => credential.origin === origin) : undefined;
  if (match !== undefined) return match.apiKey;

  if (credentials.length > 0 && !warnedAboutWithheldKey) {
    warnedAboutWithheldKey = true;
    logger.warn('Embedding API is not on a chat provider origin; provider keys are not sent there', {
      embeddingOrigin: origin,
      providers: credentials.map(credential => credential.label),
    });
  }
  return null;
}

function parseEmbeddingVector(data: any): Float32Array {
  const raw = data?.data?.[0]?.embedding ?? data?.embedding;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('Embedding response did not contain a vector');
  }
  return toFloat32(raw);
}

function parseEmbeddingVectors(data: any, expected: number): Float32Array[] {
  const list: any[] = Array.isArray(data?.data) ? data.data : Array.isArray(data?.embeddings) ? data.embeddings : null;
  if (!Array.isArray(list)) {
    return [parseEmbeddingVector(data)];
  }
  const sorted = [...list].sort((a, b) => {
    const ai = typeof a?.index === 'number' ? a.index : 0;
    const bi = typeof b?.index === 'number' ? b.index : 0;
    return ai - bi;
  });
  const vectors: Float32Array[] = sorted.map(item => {
    const raw = item?.embedding ?? item;
    if (!Array.isArray(raw) || raw.length === 0) {
      throw new Error('Embedding response did not contain a vector');
    }
    return toFloat32(raw);
  });
  if (vectors.length !== expected) {
    throw new Error(`Embedding response returned ${vectors.length} vectors, expected ${expected}`);
  }
  return vectors;
}

function toFloat32(raw: any[]): Float32Array {
  const vector = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    const value = Number(raw[i]);
    if (!Number.isFinite(value)) throw new Error('Embedding response contained a non-numeric value');
    vector[i] = value;
  }
  return vector;
}

function parseOptionalPositiveInt(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : null;
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(2048, Math.floor(parsed));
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
