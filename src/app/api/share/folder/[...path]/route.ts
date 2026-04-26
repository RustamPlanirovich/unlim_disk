import { loadDiskIndex } from "@/lib/diskIndex/storage";
import { validateShareToken } from "@/lib/shareTokens/storage";
import type { DiskIndexItem } from "@/lib/diskIndex/types";
import { validatePath, ValidationError } from "@/lib/core/validation";

function formatSize(bytes: number): string {
  if (!bytes) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + " " + sizes[i];
}

function formatDate(ts: number): string {
  if (!ts) return "";
  return new Date(ts * 1000).toLocaleDateString();
}

function streamUrl(item: Extract<DiskIndexItem, { type: "file" }>, token: string): string {
  const filename = encodeURIComponent(item.filename || "file");
  const encodedToken = encodeURIComponent(token);
  if (item.isChunked && item.chunkIds?.length) {
    return `/api/stream?ids=${item.chunkIds.join(",")}&download=true&filename=${filename}&token=${encodedToken}`;
  }
  return `/api/stream?id=${item.id}&download=true&filename=${filename}&token=${encodedToken}`;
}

function escHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function expiredPage(): Response {
  const html = `<!DOCTYPE html>
<html lang="ru">
<head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Ссылка истекла</title>
<style>
  body{font-family:system-ui,sans-serif;background:#0f0f0f;color:#e0e0e0;display:flex;align-items:center;justify-content:center;height:100vh;margin:0}
  .box{text-align:center;padding:32px}
  h1{font-size:1.5rem;margin-bottom:12px}
  p{color:#888}
</style>
</head>
<body><div class="box"><h1>🔒 Ссылка истекла</h1><p>Срок действия этой ссылки закончился.</p></div></body>
</html>`;
  return new Response(html, { status: 410, headers: { "Content-Type": "text/html; charset=utf-8" } });
}

export async function GET(
  req: Request,
  context: { params: Promise<{ path: string[] }> }
) {
  const { path: segments } = await context.params;
  const token = new URL(req.url).searchParams.get("token");

  if (!token) return expiredPage();

  const shareToken = validateShareToken(token);
  if (!shareToken) return expiredPage();

  let folderPath: string;
  try {
    folderPath = validatePath(`/${segments.join("/")}`);
  } catch (error) {
    if (error instanceof ValidationError) {
      return new Response("Not found", { status: 404 });
    }
    throw error;
  }

  if (shareToken.folderPath !== folderPath) {
    return new Response("Not found", { status: 404 });
  }

  const index = await loadDiskIndex(shareToken.groupId);
  const items: DiskIndexItem[] = index.items[folderPath] ?? [];

  const folderName = segments[segments.length - 1] ?? "Folder";
  const files = items.filter((i): i is Extract<DiskIndexItem, { type: "file" }> => i.type === "file");
  const subfolders = items.filter((i): i is Extract<DiskIndexItem, { type: "folder" }> => i.type === "folder");

  const expiresDate = new Date(shareToken.expiresAt).toLocaleString();

  const rows = [
    ...subfolders.map(f => `
      <tr>
        <td class="icon">📁</td>
        <td>${escHtml(f.name)}</td>
        <td>—</td>
        <td>${formatDate(f.date)}</td>
        <td>—</td>
      </tr>`),
    ...files.map(f => `
      <tr>
        <td class="icon">📄</td>
        <td>${escHtml(f.filename)}</td>
        <td>${formatSize(f.size)}</td>
        <td>${formatDate(f.date)}</td>
        <td><a href="${streamUrl(f, token)}" class="dl">↓ Скачать</a></td>
      </tr>`),
  ].join("");

  const html = `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${escHtml(folderName)}</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:system-ui,sans-serif;background:#0f0f0f;color:#e0e0e0;padding:32px 16px}
  h1{font-size:1.5rem;margin-bottom:4px}
  .meta{color:#888;font-size:.85rem;margin-bottom:24px;display:flex;gap:16px;flex-wrap:wrap}
  .expires{color:#f59e0b}
  table{width:100%;border-collapse:collapse;font-size:.9rem}
  th{text-align:left;padding:8px 12px;border-bottom:1px solid #333;color:#888;font-weight:500}
  td{padding:8px 12px;border-bottom:1px solid #1e1e1e;vertical-align:middle}
  td.icon{width:32px;font-size:1.1rem}
  tr:hover td{background:#1a1a1a}
  a{color:#60a5fa;text-decoration:none}
  a:hover{text-decoration:underline}
  a.dl{color:#34d399;font-size:.8rem}
  .empty{color:#555;padding:32px 0;text-align:center}
</style>
</head>
<body>
<h1>📂 ${escHtml(folderName)}</h1>
<div class="meta">
  <span>${escHtml(folderPath)}</span>
  <span class="expires">Действует до: ${expiresDate}</span>
</div>
${items.length === 0
  ? `<div class="empty">Папка пуста</div>`
  : `<table>
  <thead><tr><th></th><th>Имя</th><th>Размер</th><th>Дата</th><th></th></tr></thead>
  <tbody>${rows}</tbody>
</table>`}
</body>
</html>`;

  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
