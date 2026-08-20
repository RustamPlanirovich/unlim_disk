import { getItemById } from "@/lib/diskIndex/db";
import { validateShareToken } from "@/lib/shareTokens/storage";
import type { DiskIndexFileItem } from "@/lib/diskIndex/types";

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

function escHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function streamUrl(item: DiskIndexFileItem, token: string, groupId: string): string {
  const params = new URLSearchParams({
    fileId: String(item.id),
    download: "true",
    filename: item.filename || "file",
    token,
    groupId,
  });
  return `/api/stream?${params.toString()}`;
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
<body><div class="box"><h1>Ссылка истекла</h1><p>Срок действия этой ссылки закончился.</p></div></body>
</html>`;
  return new Response(html, { status: 410, headers: { "Content-Type": "text/html; charset=utf-8" } });
}

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const token = new URL(req.url).searchParams.get("token");
  const fileId = Number(id);

  if (!token || !Number.isInteger(fileId)) return expiredPage();

  const shareToken = validateShareToken(token);
  if (!shareToken || shareToken.targetType !== "file" || shareToken.fileId !== fileId) {
    return expiredPage();
  }

  const item = await getItemById(shareToken.groupId, fileId);
  if (!item || item.type !== "file") {
    return new Response("Not found", { status: 404 });
  }

  const expiresDate = new Date(shareToken.expiresAt).toLocaleString();
  const html = `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${escHtml(item.filename)}</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:system-ui,sans-serif;background:#0f0f0f;color:#e0e0e0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px}
  main{width:100%;max-width:560px;border:1px solid #2a2a2a;border-radius:8px;padding:24px;background:#151515}
  h1{font-size:1.35rem;line-height:1.3;margin-bottom:16px;overflow-wrap:anywhere}
  .meta{display:grid;gap:8px;color:#aaa;font-size:.9rem;margin-bottom:24px}
  .expires{color:#f59e0b}
  a{display:inline-flex;align-items:center;justify-content:center;border-radius:6px;background:#22c55e;color:#051b0d;text-decoration:none;font-weight:700;padding:10px 14px}
  a:hover{background:#34d399}
</style>
</head>
<body>
<main>
  <h1>${escHtml(item.filename)}</h1>
  <div class="meta">
    <span>Размер: ${formatSize(item.size)}</span>
    <span>Дата: ${formatDate(item.date)}</span>
    <span class="expires">Действует до: ${expiresDate}</span>
  </div>
  <a href="${streamUrl(item, token, shareToken.groupId)}">Скачать файл</a>
</main>
</body>
</html>`;

  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
