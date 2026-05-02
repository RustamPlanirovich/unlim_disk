import type { BookItem } from '@/lib/books/types';
import type { DiskIndexItem } from '@/lib/diskIndex/types';

export function formatSearchSize(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
}

export function matchesDiskIndexSearch(item: { type: 'folder'; name: string } | { type: 'file'; filename?: string; description?: string; author?: string; year?: string; size?: number; tags?: string[] }, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;

  if (item.type === 'folder') {
    return item.name.toLowerCase().includes(q);
  }

  return (
    item.filename?.toLowerCase().includes(q) ||
    item.description?.toLowerCase().includes(q) ||
    item.author?.toLowerCase().includes(q) ||
    item.year?.toString().toLowerCase().includes(q) ||
    item.tags?.some(tag => tag.toLowerCase().includes(q)) ||
    formatSearchSize(item.size || 0).toLowerCase().includes(q)
  );
}
