/** Longest name the server accepts for a file or a folder. */
export const MAX_ITEM_NAME_LENGTH = 255;

/**
 * Why a file or folder name would be refused, in words the user reads, or null
 * when it is acceptable. Mirrors validateFilename / validateFolderName in
 * src/lib/core/validation.ts so the dialog can explain the problem before the
 * request; the server still checks and stays the authority.
 */
export function validateItemName(raw: string): string | null {
  const name = raw.trim();
  if (name.length === 0) return 'Введите название';
  if (name.length > MAX_ITEM_NAME_LENGTH) {
    return `Название длиннее ${MAX_ITEM_NAME_LENGTH} символов`;
  }
  if (name.includes('/') || name.includes('\\')) return 'Название не может содержать / и \\';
  if (/[\x00-\x1f]/.test(name)) return 'Название содержит управляющие символы';
  if (/[<>:"|?*]/.test(name)) return 'Нельзя использовать символы < > : " | ? *';
  if (name === '.' || name === '..') return 'Такое название использовать нельзя';
  return null;
}
