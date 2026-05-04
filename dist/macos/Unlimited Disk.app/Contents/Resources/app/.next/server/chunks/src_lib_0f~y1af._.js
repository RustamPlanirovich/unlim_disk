module.exports=[58717,e=>{"use strict";var t=e.i(41750);function n(e,t){let n={};for(let e of t)n[e.chunk_index]=e.message_id;return{uploadId:e.upload_id,filename:e.filename,path:e.path,mimeType:e.mime_type,originalSize:e.original_size,totalChunks:e.total_chunks,...null!==e.chunk_size?{chunkSize:e.chunk_size}:{},chunkMessageIds:n,status:e.status,createdAt:e.created_at,updatedAt:e.updated_at}}function a(e){return(0,t.getStateDb)().prepare(`
    SELECT chunk_index, message_id
    FROM chunk_session_messages
    WHERE upload_id = ?
    ORDER BY chunk_index ASC
  `).all(e)}function i(e){return 0===e.length?0:Math.max(...e.map(e=>e.chunk_index))+1}function s(e){let i=(0,t.getStateDb)().prepare(`
    SELECT upload_id, filename, path, mime_type, original_size, total_chunks, chunk_size, status, created_at, updated_at
    FROM chunk_sessions
    WHERE upload_id = ?
  `).get(e);return i?n(i,a(e)):null}function r(e){let t=a(e.uploadId);return Math.max(e.totalChunks,i(t))}function u(e,t){return(void 0===t.filename||e.filename===t.filename)&&(void 0===t.path||e.path===t.path)&&(void 0===t.originalSize||e.originalSize===t.originalSize)&&(void 0===t.chunkSize||void 0===e.chunkSize||e.chunkSize===t.chunkSize)&&(void 0===t.totalChunks||r(e)===t.totalChunks)&&!0}function o(e){return a(e).map(e=>e.message_id)}e.s(["deleteSession",0,function(e){let n=(0,t.getStateDb)();n.transaction(e=>{n.prepare("DELETE FROM chunk_session_messages WHERE upload_id = ?").run(e),n.prepare("DELETE FROM chunk_sessions WHERE upload_id = ?").run(e)})(e)},"findLatestCompletedSessionChunkIds",0,function(e,n,a){let i=(0,t.getStateDb)().prepare(`
    SELECT upload_id
    FROM chunk_sessions
    WHERE filename = ? AND path = ? AND original_size = ? AND status = 'completed'
    ORDER BY updated_at DESC
    LIMIT 1
  `).get(e,n,a);if(!i)return null;let s=o(i.upload_id);return s.length>0?s:null},"findLatestResumableSession",0,function(e){for(let i of(0,t.getStateDb)().prepare(`
    SELECT upload_id, filename, path, mime_type, original_size, total_chunks, chunk_size, status, created_at, updated_at
    FROM chunk_sessions
    WHERE filename = ?
      AND path = ?
      AND original_size = ?
      AND status = 'uploading'
    ORDER BY updated_at DESC
    LIMIT 10
  `).all(e.filename,e.path,e.originalSize)){let t=n(i,a(i.upload_id));if(u(t,e))return t}return null},"getAllSessionChunkIds",0,o,"getCompletedChunkIds",0,function(e){let t=a(e.uploadId),n=Math.max(e.totalChunks,i(t)),s={};for(let e of t)s[e.chunk_index]=e.message_id;let r=[];for(let e=0;e<n;e++){let t=s[e];if(void 0===t)return null;r.push(t)}return r},"getSession",0,s,"getSessionExpectedTotalChunks",0,r,"isSessionCompatible",0,u,"markSessionCanceled",0,function(e){(0,t.getStateDb)().prepare(`
    UPDATE chunk_sessions
    SET status = 'canceled', updated_at = ?
    WHERE upload_id = ?
  `).run(Date.now(),e)},"markSessionCompleted",0,function(e){(0,t.getStateDb)().prepare(`
    UPDATE chunk_sessions
    SET status = 'completed', updated_at = ?
    WHERE upload_id = ?
  `).run(Date.now(),e)},"markSessionFailed",0,function(e){(0,t.getStateDb)().prepare(`
    UPDATE chunk_sessions
    SET status = 'failed', updated_at = ?
    WHERE upload_id = ?
  `).run(Date.now(),e)},"pruneOldSessions",0,function(){let e=(0,t.getStateDb)(),n=Date.now()-6048e5;e.prepare(`
    DELETE FROM chunk_sessions
    WHERE status IN ('completed', 'failed', 'canceled') AND updated_at < ?
  `).run(n)},"recordChunk",0,function(e,n,a){let i=(0,t.getStateDb)();return i.transaction((e,t,n)=>i.prepare("SELECT 1 FROM chunk_sessions WHERE upload_id = ?").get(e)?(i.prepare(`
      INSERT OR REPLACE INTO chunk_session_messages (upload_id, chunk_index, message_id)
      VALUES (?, ?, ?)
    `).run(e,t,n),i.prepare("UPDATE chunk_sessions SET updated_at = ? WHERE upload_id = ?").run(Date.now(),e),s(e)):null)(e,n,a)},"updateSessionTotalChunks",0,function(e,n){(0,t.getStateDb)().prepare(`
    UPDATE chunk_sessions
    SET total_chunks = ?, updated_at = ?
    WHERE upload_id = ?
  `).run(n,Date.now(),e)},"upsertSession",0,function(e){let n=(0,t.getStateDb)(),a=n.prepare(`
    INSERT INTO chunk_sessions (
      upload_id, filename, path, mime_type, original_size, total_chunks, chunk_size, status, created_at, updated_at
    ) VALUES (
      @uploadId, @filename, @path, @mimeType, @originalSize, @totalChunks, @chunkSize, @status, @createdAt, @updatedAt
    )
    ON CONFLICT(upload_id) DO UPDATE SET
      filename = excluded.filename,
      path = excluded.path,
      mime_type = excluded.mime_type,
      original_size = excluded.original_size,
      total_chunks = excluded.total_chunks,
      chunk_size = excluded.chunk_size,
      status = excluded.status,
      updated_at = excluded.updated_at
  `),i=n.prepare(`
    INSERT OR REPLACE INTO chunk_session_messages (upload_id, chunk_index, message_id)
    VALUES (?, ?, ?)
  `);n.transaction(e=>{let t=Date.now();for(let[n,s]of(a.run({...e,chunkSize:e.chunkSize??null,updatedAt:t}),Object.entries(e.chunkMessageIds)))i.run(e.uploadId,Number(n),s)})(e)}])},6126,e=>{"use strict";var t=e.i(54799),n=e.i(41750);function a(e,a,i,s,r){let u=(0,n.getStateDb)(),o=Date.now(),l={token:t.default.randomBytes(24).toString("hex"),targetType:e,folderPath:a,groupId:i,expiresAt:o+s,createdAt:o};return"number"==typeof r&&(l.fileId=r),u.transaction(e=>{u.prepare("DELETE FROM share_tokens WHERE expires_at <= ? OR revoked_at IS NOT NULL").run(Date.now()),u.prepare(`
      INSERT INTO share_tokens (token, target_type, folder_path, file_id, group_id, expires_at, created_at, revoked_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
    `).run(e.token,e.targetType,e.folderPath,e.fileId??null,e.groupId,e.expiresAt,e.createdAt)})(l),l}e.s(["createFileShareToken",0,function(e,t,n,i){return a("file",e,n,i,t)},"createShareToken",0,function(e,t,n){return a("folder",e,t,n)},"validateShareToken",0,function(e){let t,a=(0,n.getStateDb)().prepare(`
    SELECT token, target_type, folder_path, file_id, group_id, expires_at, created_at
    FROM share_tokens
    WHERE token = ? AND revoked_at IS NULL AND expires_at > ?
  `).get(e,Date.now());return a?(t={token:a.token,targetType:"file"===a.target_type?"file":"folder",folderPath:a.folder_path,groupId:a.group_id,expiresAt:a.expires_at,createdAt:a.created_at},"number"==typeof a.file_id&&(t.fileId=a.file_id),t):null}])},91180,e=>{"use strict";let t="ud_session";function n(){let e=process.env.APP_SESSION_SECRET;if(e)return e;let t=process.env.TELEGRAM_API_HASH;return t?`telegram-api-hash:${t}`:`telegram-session:${process.env.TELEGRAM_SESSION||""}`}async function a(e,t=n()){let i=await crypto.subtle.importKey("raw",new TextEncoder().encode(t),{name:"HMAC",hash:"SHA-256"},!1,["sign"]),s=await crypto.subtle.sign("HMAC",i,new TextEncoder().encode(e));return Buffer.from(s).toString("base64url")}async function i(){var e;let t=(e=JSON.stringify({v:1,iat:Date.now(),exp:Date.now()+2592e6}),Buffer.from(e).toString("base64url"));return`${t}.${await a(t)}`}async function s(e){let t,i,s,r;if(!e)return!1;let[u,o]=e.split(".");if(!u||!o)return!1;let l=[n(),...(t=process.env.TELEGRAM_API_HASH||"",i=process.env.TELEGRAM_SESSION||"",s=`${t}:${i}`,r=n(),s&&s!==r?[s]:[])],d=!1;for(let e of l)if(function(e,t){if(e.length!==t.length)return!1;let n=new TextEncoder().encode(e),a=new TextEncoder().encode(t),i=0;for(let e=0;e<n.length;e++){let t=n[e],s=a[e];if(void 0===t||void 0===s)return!1;i|=t^s}return 0===i}(await a(u,e),o)){d=!0;break}if(!d)return!1;try{let e=JSON.parse(Buffer.from(u,"base64url").toString("utf-8"));return"number"==typeof e.exp&&e.exp>Date.now()}catch{return!1}}async function r(e){return e.cookies.set(t,await i(),{httpOnly:!0,sameSite:"lax",secure:!0,path:"/",maxAge:2592e3}),e}e.s(["clearSessionCookie",0,function(e){return e.cookies.set(t,"",{httpOnly:!0,sameSite:"lax",secure:!0,path:"/",maxAge:0}),e},"hasLocalConfiguredTelegramSession",0,function(e){if(!process.env.TELEGRAM_SESSION)return!1;try{let{hostname:t}=new URL(e);return["localhost","127.0.0.1","::1","[::1]"].includes(t)}catch{return!1}},"setSessionCookie",0,r,"verifyAppSessionCookie",0,s])}];

//# sourceMappingURL=src_lib_0f~y1af._.js.map