const MAX_FILENAME_LENGTH = 255;
const MAX_PATH_LENGTH = 4096;
const MAX_DESCRIPTION_LENGTH = 5000;
const MIN_YEAR = 1900;
const MAX_YEAR = 2100;
const MAX_FILE_SIZE = 2 * 1024 * 1024 * 1024; // 2GB
const INVALID_PATH_CHARS = /[<>:"|?*\x00-\x1f]/;

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

function validatePathSegments(rawPath: string, kind: 'absolute' | 'relative'): string[] {
  if (!rawPath) {
    throw new ValidationError(kind === 'absolute' ? 'Path is required' : 'Relative path is required');
  }

  if (rawPath.length > MAX_PATH_LENGTH) {
    throw new ValidationError(`Path exceeds maximum length of ${MAX_PATH_LENGTH}`);
  }

  if (rawPath.includes('\\')) {
    throw new ValidationError('Path must use forward slashes only');
  }

  if (INVALID_PATH_CHARS.test(rawPath)) {
    throw new ValidationError('Path contains invalid characters');
  }

  if (kind === 'absolute') {
    if (!rawPath.startsWith('/')) {
      throw new ValidationError('Path must start with /');
    }
  } else if (rawPath.startsWith('/')) {
    throw new ValidationError('Relative path must not start with /');
  }

  if (rawPath.includes('//')) {
    throw new ValidationError('Path contains empty segments');
  }

  const normalizedPath = rawPath === '/' ? '/' : rawPath.replace(/\/+$/, '');
  const pathWithoutPrefix = kind === 'absolute'
    ? normalizedPath.slice(1)
    : normalizedPath;

  if (pathWithoutPrefix === '') {
    return [];
  }

  const segments = pathWithoutPrefix.split('/');
  for (const segment of segments) {
    if (!segment) {
      throw new ValidationError('Path contains empty segments');
    }
    if (segment === '.' || segment === '..') {
      throw new ValidationError('Path contains forbidden segments');
    }
  }

  return segments;
}

export function validatePath(path: string): string {
  const segments = validatePathSegments(path, 'absolute');
  return segments.length === 0 ? '/' : `/${segments.join('/')}`;
}

export function validateRelativePath(path: string): string {
  const segments = validatePathSegments(path, 'relative');
  if (segments.length === 0) {
    throw new ValidationError('Relative path is required');
  }
  return segments.join('/');
}

export function joinValidatedPath(basePath: string, relativePath: string): string {
  const normalizedBasePath = validatePath(basePath);
  const normalizedRelativePath = validateRelativePath(relativePath);
  return normalizedBasePath === '/'
    ? `/${normalizedRelativePath}`
    : `${normalizedBasePath}/${normalizedRelativePath}`;
}

export function validateFilename(filename: string): string {
  if (!filename || filename.trim().length === 0) {
    throw new ValidationError('Filename is required');
  }

  const trimmed = filename.trim();

  if (trimmed.length > MAX_FILENAME_LENGTH) {
    throw new ValidationError(`Filename exceeds maximum length of ${MAX_FILENAME_LENGTH}`);
  }

  if (/[<>:"|?*\x00-\x1f]/.test(trimmed)) {
    throw new ValidationError('Filename contains invalid characters');
  }

  if (trimmed === '.' || trimmed === '..') {
    throw new ValidationError('Invalid filename');
  }

  if (trimmed.includes('/') || trimmed.includes('\\')) {
    throw new ValidationError('Filename cannot contain path separators');
  }

  return trimmed;
}

export function validateFolderName(name: string): string {
  if (!name || name.trim().length === 0) {
    throw new ValidationError('Folder name is required');
  }

  const trimmed = name.trim();

  if (trimmed.length > MAX_FILENAME_LENGTH) {
    throw new ValidationError(`Folder name exceeds maximum length of ${MAX_FILENAME_LENGTH}`);
  }

  if (/[<>:"|?*\x00-\x1f/\\]/.test(trimmed)) {
    throw new ValidationError('Folder name contains invalid characters');
  }

  if (trimmed === '.' || trimmed === '..') {
    throw new ValidationError('Invalid folder name');
  }

  return trimmed;
}

export function validateMetadata(metadata: {
  filename?: string;
  description?: string;
  author?: string;
  year?: number | string;
  coverUrl?: string;
  tags?: string[] | string;
  isBroken?: boolean;
}): void {
  if (metadata.filename !== undefined) {
    validateFilename(metadata.filename);
  }

  if (metadata.description !== undefined && typeof metadata.description === 'string') {
    if (metadata.description.length > MAX_DESCRIPTION_LENGTH) {
      throw new ValidationError(`Description exceeds maximum length of ${MAX_DESCRIPTION_LENGTH}`);
    }
  }

  if (metadata.author !== undefined && typeof metadata.author === 'string') {
    if (metadata.author.length > 500) {
      throw new ValidationError('Author name exceeds maximum length of 500');
    }
  }

  if (metadata.year !== undefined && metadata.year !== '') {
    const year = typeof metadata.year === 'string' ? parseInt(metadata.year, 10) : metadata.year;
    if (isNaN(year) || year < MIN_YEAR || year > MAX_YEAR) {
      throw new ValidationError(`Year must be between ${MIN_YEAR} and ${MAX_YEAR}`);
    }
  }

  if (metadata.coverUrl !== undefined && typeof metadata.coverUrl === 'string' && metadata.coverUrl !== '') {
    if (metadata.coverUrl.length > 2048) {
      throw new ValidationError('Cover URL exceeds maximum length of 2048');
    }
    try {
      new URL(metadata.coverUrl);
    } catch {
      throw new ValidationError('Invalid cover URL format');
    }
  }

  if (metadata.tags !== undefined) {
    const tags = Array.isArray(metadata.tags)
      ? metadata.tags
      : typeof metadata.tags === 'string'
        ? metadata.tags.split(',')
        : [];
    if (tags.length > 50) {
      throw new ValidationError('Too many tags; maximum is 50');
    }
    for (const tag of tags) {
      if (typeof tag !== 'string') {
        throw new ValidationError('Tags must be strings');
      }
      if (tag.trim().length > 64) {
        throw new ValidationError('Tag exceeds maximum length of 64');
      }
    }
  }

  if (metadata.isBroken !== undefined && typeof metadata.isBroken !== 'boolean') {
    throw new ValidationError('Broken flag must be boolean');
  }
}

export function validateFileSize(size: number): void {
  if (size < 0) {
    throw new ValidationError('File size cannot be negative');
  }

  if (size > MAX_FILE_SIZE) {
    throw new ValidationError(`File size exceeds maximum of ${MAX_FILE_SIZE / (1024 * 1024 * 1024)}GB`);
  }
}

export function validateSearchQuery(query: string): string {
  if (!query) return '';

  if (query.length > 500) {
    throw new ValidationError('Search query too long');
  }

  return query.trim();
}

export function sanitizeMetadata(metadata: Record<string, any>): Record<string, any> {
  const allowed = ['type', 'filename', 'name', 'path', 'description', 'author', 'year', 'coverUrl', 'category', 'tags', 'isBroken', 'uploadId', 'originalFilename', 'originalSize', 'mimeType', 'chunkIndex', 'totalChunks'];

  const sanitized: Record<string, any> = {};

  for (const key of allowed) {
    if (key in metadata) {
      sanitized[key] = key === 'tags' ? normalizeTags(metadata[key]) : metadata[key];
    }
  }

  return sanitized;
}

export function normalizeTags(value: unknown): string[] {
  const raw = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(',')
      : [];

  const seen = new Set<string>();
  const tags: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const tag = item.trim().replace(/\s+/g, ' ');
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
  }
  return tags;
}
