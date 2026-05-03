const BOOK_EXTENSIONS = ['.epub', '.pdf', '.mobi', '.azw', '.azw3', '.fb2', '.djvu', '.djv'];
const AUDIO_EXTENSIONS = ['.mp3', '.m4a', '.wav', '.flac', '.ogg', '.aac', '.wma', '.opus'];
const VIDEO_EXTENSIONS = ['.mp4', '.mkv', '.avi', '.mov', '.wmv', '.flv', '.webm', '.m4v'];
const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.gif', '.bmp', '.webp', '.svg', '.ico'];
const DOCUMENT_EXTENSIONS = ['.doc', '.docx', '.txt', '.rtf', '.odt'];
const ARCHIVE_EXTENSIONS = ['.zip', '.rar', '.7z', '.tar', '.gz', '.bz2'];
const DJVU_EXTENSIONS = ['.djvu', '.djv'];
const DJVU_MIME_TYPES = ['image/vnd.djvu', 'image/vnd-djvu', 'application/x-djvu'];
const FB2_EXTENSIONS = ['.fb2'];
const FB2_MIME_TYPES = ['application/x-fictionbook+xml', 'application/x-fictionbuilder'];

export function getFileExtension(filename: string): string {
  const lastDot = filename.lastIndexOf('.');
  if (lastDot === -1) return '';
  return filename.slice(lastDot).toLowerCase();
}

export function isBook(filename: string): boolean {
  const ext = getFileExtension(filename);
  return BOOK_EXTENSIONS.includes(ext);
}

export function isDjvuFile(filename?: string | null, mimeType?: string | null): boolean {
  const normalizedMimeType = mimeType?.toLowerCase();
  if (normalizedMimeType && DJVU_MIME_TYPES.includes(normalizedMimeType)) return true;

  const ext = filename ? getFileExtension(filename) : '';
  return DJVU_EXTENSIONS.includes(ext);
}

export function isFb2File(filename?: string | null, mimeType?: string | null): boolean {
  const normalizedMimeType = mimeType?.toLowerCase();
  if (normalizedMimeType && FB2_MIME_TYPES.includes(normalizedMimeType)) return true;

  const ext = filename ? getFileExtension(filename) : '';
  return FB2_EXTENSIONS.includes(ext);
}

export function isAudioFile(filename: string): boolean {
  const ext = getFileExtension(filename);
  return AUDIO_EXTENSIONS.includes(ext);
}

export function isVideoFile(filename: string): boolean {
  const ext = getFileExtension(filename);
  return VIDEO_EXTENSIONS.includes(ext);
}

export function isImageFile(filename: string): boolean {
  const ext = getFileExtension(filename);
  return IMAGE_EXTENSIONS.includes(ext);
}

export function isDocumentFile(filename: string): boolean {
  const ext = getFileExtension(filename);
  return DOCUMENT_EXTENSIONS.includes(ext);
}

export function isArchiveFile(filename: string): boolean {
  const ext = getFileExtension(filename);
  return ARCHIVE_EXTENSIONS.includes(ext);
}

export type FileCategory = 'book' | 'audio' | 'video' | 'image' | 'document' | 'archive' | 'other';

export function getFileCategory(filename: string): FileCategory {
  if (isBook(filename)) return 'book';
  if (isAudioFile(filename)) return 'audio';
  if (isVideoFile(filename)) return 'video';
  if (isImageFile(filename)) return 'image';
  if (isDocumentFile(filename)) return 'document';
  if (isArchiveFile(filename)) return 'archive';
  return 'other';
}

export function getMimeType(filename: string): string {
  const ext = getFileExtension(filename);

  const mimeTypes: Record<string, string> = {
    '.epub': 'application/epub+zip',
    '.pdf': 'application/pdf',
    '.mobi': 'application/x-mobipocket-ebook',
    '.azw': 'application/vnd.amazon.ebook',
    '.azw3': 'application/vnd.amazon.ebook',
    '.fb2': 'application/x-fictionbook+xml',
    '.djvu': 'image/vnd.djvu',
    '.djv': 'image/vnd.djvu',
    '.mp3': 'audio/mpeg',
    '.m4a': 'audio/mp4',
    '.wav': 'audio/wav',
    '.flac': 'audio/flac',
    '.ogg': 'audio/ogg',
    '.aac': 'audio/aac',
    '.wma': 'audio/x-ms-wma',
    '.opus': 'audio/opus',
    '.mp4': 'video/mp4',
    '.mkv': 'video/x-matroska',
    '.avi': 'video/x-msvideo',
    '.mov': 'video/quicktime',
    '.wmv': 'video/x-ms-wmv',
    '.flv': 'video/x-flv',
    '.webm': 'video/webm',
    '.m4v': 'video/x-m4v',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.gif': 'image/gif',
    '.bmp': 'image/bmp',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.doc': 'application/msword',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.txt': 'text/plain',
    '.rtf': 'application/rtf',
    '.odt': 'application/vnd.oasis.opendocument.text',
    '.zip': 'application/zip',
    '.rar': 'application/vnd.rar',
    '.7z': 'application/x-7z-compressed',
    '.tar': 'application/x-tar',
    '.gz': 'application/gzip',
    '.bz2': 'application/x-bzip2',
  };

  return mimeTypes[ext] || 'application/octet-stream';
}
