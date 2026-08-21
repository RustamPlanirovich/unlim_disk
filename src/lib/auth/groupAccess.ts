/**
 * Which disks (Telegram groups) a plain user may open.
 *
 * `allowed_sections` decides which tabs someone gets and `allowed_paths` which
 * folders they see inside them; neither says anything about *which disk* is
 * being listed. That did not matter while there was one, but every group is a
 * separate namespace of paths and ids, so a second disk needs its own grant —
 * otherwise `/Books` on the secondary disk is reachable by anyone whose ACL
 * happens to allow `/Books` on the primary one.
 *
 * Stored as a comma-separated list of group ids, next to the two columns above
 * and parsed the same way. The ids are validated against the configured groups
 * before they are written, so a stored list only ever names real disks — a
 * group that is later removed simply stops matching.
 */

/**
 * Parses the stored column.
 *
 * `null` means "not configured", which is the default for every existing row
 * and resolves to the active disk alone — exactly what those accounts could
 * reach before this column existed, so no backfill is needed. An explicitly
 * emptied list is stored as '-' and honoured as "no disks at all".
 */
export function parseGroupIds(raw: string | null | undefined): string[] | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed === '-') return [];

  const parsed = trimmed
    .split(',')
    .map(part => part.trim())
    .filter(Boolean);

  // A value that survived nothing but junk falls back to "not configured"
  // rather than locking the account out of the disk it already had.
  return parsed.length > 0 ? parsed : null;
}

/** Serialises for storage. The empty set becomes '-' to stay distinct from "not configured". */
export function serializeGroupIds(ids: readonly string[]): string {
  const clean = Array.from(new Set(
    ids
      .map(id => String(id).trim())
      // A comma inside an id would split into two on the way back out.
      .filter(id => id.length > 0 && !id.includes(',')),
  ));
  return clean.length > 0 ? clean.join(',') : '-';
}

/**
 * Whether the given disk is reachable with this grant.
 *
 * `activeGroupId` is what "not configured" resolves to; pass an empty string
 * when there is no active group, and such an account reaches nothing.
 */
export function isGroupAllowed(
  groupId: string,
  raw: string | null | undefined,
  activeGroupId: string,
): boolean {
  if (!groupId) return false;
  const allowed = parseGroupIds(raw);
  if (allowed === null) return Boolean(activeGroupId) && groupId === activeGroupId;
  return allowed.includes(groupId);
}

/** The disks this grant resolves to, for building a user's own disk list. */
export function resolveAllowedGroupIds(
  raw: string | null | undefined,
  activeGroupId: string,
): string[] {
  const allowed = parseGroupIds(raw);
  if (allowed === null) return activeGroupId ? [activeGroupId] : [];
  return allowed;
}
