import fs from 'fs';
import { dataPath } from '@/lib/paths';
import { CATEGORIES, type BookCategory } from './types';
import { processSingleton } from '@/lib/core/processSingleton';

/**
 * Categories the user added from the book form. The built-in list in
 * `CATEGORIES` stays hardcoded; this file only carries the extras, so a new
 * release can add built-ins without touching saved state.
 */
const CATEGORIES_PATH = dataPath('book-categories.json');

const DEFAULT_ICON = '🏷️';
const MAX_NAME_LENGTH = 40;
const MAX_ICON_LENGTH = 8;
const MAX_CUSTOM_CATEGORIES = 200;

/** Palette for categories saved without an explicit colour. */
const CUSTOM_COLORS = ['#38bdf8', '#f472b6', '#34d399', '#fbbf24', '#a78bfa', '#fb7185', '#4ade80', '#60a5fa'];

const RESERVED_IDS = new Set(CATEGORIES.map(category => category.id));

const TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'i',
  к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f',
  х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

// Process-wide (see processSingleton): a save in one route must not leave
// another route's copy serving the old value.
const cache = processSingleton('customCategories', () => ({ value: null as BookCategory[] | null }));

export function loadCustomCategories(): BookCategory[] {
  if (cache.value) return cache.value;
  try {
    const raw = fs.readFileSync(CATEGORIES_PATH, 'utf-8');
    const parsed = JSON.parse(raw) as unknown;
    cache.value = normalizeList(parsed);
  } catch {
    cache.value = [];
  }
  return cache.value;
}

export interface AddCategoryInput {
  name: string;
  icon?: string;
  color?: string;
}

export interface AddCategoryResult {
  category: BookCategory;
  /** false when the category already existed, so the caller can stay quiet. */
  created: boolean;
}

/**
 * Adds a category, or returns the existing one when the id or the name is
 * already taken (including by a built-in) — the form is allowed to be pressed
 * twice without producing duplicates.
 */
export function addCustomCategory(input: AddCategoryInput): AddCategoryResult {
  const name = String(input.name || '').trim().slice(0, MAX_NAME_LENGTH);
  if (!name) throw new Error('Название категории обязательно');

  const id = categoryIdFromName(name);
  const existingBuiltIn = CATEGORIES.find(category => category.id === id || sameName(category.name, name));
  if (existingBuiltIn) return { category: existingBuiltIn, created: false };

  const custom = loadCustomCategories();
  const existing = custom.find(category => category.id === id || sameName(category.name, name));
  if (existing) return { category: existing, created: false };

  if (custom.length >= MAX_CUSTOM_CATEGORIES) {
    throw new Error(`Слишком много своих категорий (максимум ${MAX_CUSTOM_CATEGORIES})`);
  }

  const category: BookCategory = {
    id,
    name,
    icon: normalizeIcon(input.icon),
    color: normalizeColor(input.color, id),
  };
  saveCustomCategories([...custom, category]);
  return { category, created: true };
}

export function removeCustomCategory(id: string): boolean {
  const custom = loadCustomCategories();
  const next = custom.filter(category => category.id !== id);
  if (next.length === custom.length) return false;
  saveCustomCategories(next);
  return true;
}

/** Slug used as the stored `category` value on a book. */
export function categoryIdFromName(name: string): string {
  const slug = name
    .toLowerCase()
    .split('')
    .map(char => TRANSLIT[char] ?? char)
    .join('')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);

  const base = slug || `cat-${hashString(name).toString(36)}`;
  if (!RESERVED_IDS.has(base)) return base;
  // A user category must never collide with a built-in id, or the two would
  // share a filter and a counter.
  return `${base}-custom`;
}

function saveCustomCategories(categories: BookCategory[]): void {
  fs.writeFileSync(CATEGORIES_PATH, JSON.stringify(categories, null, 2), 'utf-8');
  cache.value = categories;
}

function normalizeList(value: unknown): BookCategory[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: BookCategory[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue;
    const raw = entry as Record<string, unknown>;
    const id = String(raw['id'] || '').trim();
    const name = String(raw['name'] || '').trim().slice(0, MAX_NAME_LENGTH);
    if (!id || !name || seen.has(id) || RESERVED_IDS.has(id)) continue;
    seen.add(id);
    result.push({
      id,
      name,
      icon: normalizeIcon(raw['icon']),
      color: normalizeColor(raw['color'], id),
    });
  }
  return result;
}

function normalizeIcon(value: unknown): string {
  const icon = typeof value === 'string' ? value.trim() : '';
  return icon ? Array.from(icon).slice(0, 2).join('').slice(0, MAX_ICON_LENGTH) : DEFAULT_ICON;
}

function normalizeColor(value: unknown, id: string): string {
  const color = typeof value === 'string' ? value.trim() : '';
  if (/^#[0-9a-fA-F]{6}$/.test(color)) return color.toLowerCase();
  return CUSTOM_COLORS[hashString(id) % CUSTOM_COLORS.length] ?? '#64748b';
}

function sameName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function hashString(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i++) {
    hash = (hash * 31 + value.charCodeAt(i)) % 0x7fffffff;
  }
  return hash;
}
