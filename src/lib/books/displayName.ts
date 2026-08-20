/**
 * Отображаемое имя книги по метаданным из самого файла.
 *
 * Файл в библиотеке часто называется так, как его отдал источник: `156686.epub`,
 * `scan_0012.pdf`, хеш без единой буквы. Название книги при этом лежит внутри
 * файла, и extract-metadata его уже достаёт — но раньше оно попадало только в
 * поисковый заголовок, а в списке книг всё так же стояло `156686.epub`.
 *
 * Переименование делается не всегда: если имя уже осмысленное («Толстой - Война
 * и мир.epub»), внутренний заголовок EPUB или PDF не повод его перебивать — он у
 * многих файлов оказывается «Untitled» или «Microsoft Word - doc1». Поэтому
 * меняется только то имя, из которого о книге ничего не понять.
 */

/** Ниже этого заголовок — не название, а мусор из служебного поля. */
const MIN_TITLE_LENGTH = 2;
/** Имя файла ограничено 255 символами; на расширение и запас остаётся хвост. */
const MAX_BASE_LENGTH = 180;

/** Имена, в которых заведомо нет названия книги. */
const PLACEHOLDER_BASE_PATTERNS: RegExp[] = [
  /^\d+$/,
  /^[0-9a-f]{8,}$/i,
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^(?:e?book|file|doc|document|scan|img|image|photo|page|out|output|untitled|unknown|noname|new|tmp|temp|copy|download|print|upload)[\s._()-]*\d*$/i,
];

/** Заголовки, которые в это поле пишут генераторы файлов, а не авторы книг. */
const JUNK_TITLE_PATTERNS: RegExp[] = [
  /^(?:untitled|unknown|none|null|no title|title|document\d*|doc\d*|new document|без названия|документ\d*|книга)$/i,
  /^\d+$/,
];

export interface BookDisplayNameProposal {
  /** Новое имя файла вместе с расширением. */
  filename: string;
  /** То же название без расширения — им же обновляется заголовок в поиске. */
  title: string;
}

/**
 * Новое имя файла по вытащенному из него названию, либо null — если текущее имя
 * и так осмысленное, а заголовок не годится или ничего не добавляет.
 */
export function proposeBookDisplayName(currentFilename: string, rawTitle: string): BookDisplayNameProposal | null {
  const filename = (currentFilename || '').trim();
  if (!filename) return null;

  const title = cleanExtractedTitle(rawTitle);
  if (!title) return null;

  const extension = fileExtension(filename);
  const base = extension ? filename.slice(0, filename.length - extension.length - 1) : filename;
  if (!isPlaceholderBaseName(base)) return null;

  // Имя вроде «156686 100 великих открытий.epub» название уже несёт: менять его
  // значит только терять номер, по которому файл ищется у источника.
  if (normalizeForCompare(base).includes(normalizeForCompare(title))) return null;

  const nextBase = limitLength(title);
  if (!nextBase) return null;

  const nextFilename = extension ? `${nextBase}.${extension}` : nextBase;
  if (nextFilename === filename) return null;

  return { filename: nextFilename, title: nextBase };
}

/** Заголовок из метаданных, пригодный для имени файла, либо пустая строка. */
export function cleanExtractedTitle(rawTitle: string): string {
  let title = (rawTitle || '')
    // Служебные заголовки Word и вёрстки: «Microsoft Word - kniga.doc».
    .replace(/^microsoft\s+word\s*-\s*/i, '')
    .replace(/^untitled\s*-\s*/i, '')
    // Запрещённое в именах файлов и управляющие символы — до склейки пробелов.
    .replace(/[<>:"|?*\\/]/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Хвост исходного файла вёрстки к названию ничего не добавляет.
  title = title.replace(/\.(?:doc|docx|rtf|pdf|indd|qxd|pmd|odt|txt|fb2|epub)$/i, '').trim();
  // Точки и дефисы по краям ломают имя файла или просто мусорят.
  title = title.replace(/^[\s.\-_]+/, '').replace(/[\s.\-_]+$/, '').trim();

  if (title.length < MIN_TITLE_LENGTH) return '';
  if (JUNK_TITLE_PATTERNS.some(pattern => pattern.test(title))) return '';
  // Хотя бы одна буква: «1 2 3» названием не считается.
  if (!/\p{L}/u.test(title)) return '';
  return title;
}

/** Имя, из которого о книге ничего не понять. */
export function isPlaceholderBaseName(base: string): boolean {
  const trimmed = (base || '').trim();
  if (!trimmed) return true;
  if (PLACEHOLDER_BASE_PATTERNS.some(pattern => pattern.test(trimmed))) return true;

  const letters = trimmed.match(/\p{L}/gu)?.length ?? 0;
  // Ни одной буквы (`1663594288`, `2021_03_14`) или буквы тонут в цифрах
  // (`9785171234567v2`) — названия здесь нет.
  if (letters < 4) return true;
  return letters / trimmed.replace(/\s+/g, '').length < 0.35;
}

function fileExtension(filename: string): string {
  const match = filename.match(/\.([a-z0-9]{1,8})$/i);
  return match?.[1] ?? '';
}

/** Обрезка по границе слова, чтобы длинное название не рвалось посередине. */
function limitLength(title: string): string {
  if (title.length <= MAX_BASE_LENGTH) return title;
  const cut = title.slice(0, MAX_BASE_LENGTH);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > MAX_BASE_LENGTH / 2 ? cut.slice(0, lastSpace) : cut)
    .replace(/[\s.\-_]+$/, '')
    .trim();
}

function normalizeForCompare(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}
