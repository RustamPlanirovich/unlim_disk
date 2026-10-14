import { getItemStreamUrl, type DriveItem } from "@/lib/drive/types";

/**
 * Pause between the downloads of a bulk selection.
 *
 * Browsers treat a burst of programmatic downloads as abuse: Chrome keeps only
 * the first unless the site was allowed "multiple downloads", and mobile
 * Safari silently drops clicks that arrive while its previous download sheet
 * is still opening. A second between files is long enough for both and short
 * enough not to feel stalled.
 */
export const BULK_DOWNLOAD_DELAY_MS = 1000;

/**
 * Downloads a file straight to the device the user is holding.
 *
 * The drive used to start a server job instead, which wrote the file into the
 * server's own ~/Downloads and only showed that path — useless from a phone or
 * any other computer. `/api/stream?…&download=true` answers with
 * `Content-Disposition: attachment`, so the browser saves the stream itself and
 * shows its usual progress; the item's disk travels in the URL because ids are
 * message ids, unique per disk only.
 */
export function downloadToBrowser(item: DriveItem): void {
  if (item.type === "folder") return;
  const link = document.createElement("a");
  link.href = getItemStreamUrl(item, true);
  link.download = item.filename !== undefined && item.filename !== "" ? item.filename : "download";
  link.rel = "noopener";
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

/**
 * Downloads several files one after another, `delayMs` apart (see
 * BULK_DOWNLOAD_DELAY_MS for why they cannot all start at once). Folders are
 * skipped: a folder has no stream of its own.
 */
export async function downloadManyToBrowser(items: DriveItem[], delayMs: number = BULK_DOWNLOAD_DELAY_MS): Promise<void> {
  const files = items.filter(item => item.type === "file");
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    if (file === undefined) continue;
    downloadToBrowser(file);
    if (i < files.length - 1) await new Promise(resolve => setTimeout(resolve, delayMs));
  }
}
