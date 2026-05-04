module.exports=[18622,(e,t,a)=>{t.exports=e.x("next/dist/compiled/next-server/app-page-turbo.runtime.prod.js",()=>require("next/dist/compiled/next-server/app-page-turbo.runtime.prod.js"))},32319,(e,t,a)=>{t.exports=e.x("next/dist/server/app-render/work-unit-async-storage.external.js",()=>require("next/dist/server/app-render/work-unit-async-storage.external.js"))},56704,(e,t,a)=>{t.exports=e.x("next/dist/server/app-render/work-async-storage.external.js",()=>require("next/dist/server/app-render/work-async-storage.external.js"))},24725,(e,t,a)=>{t.exports=e.x("next/dist/server/app-render/after-task-async-storage.external.js",()=>require("next/dist/server/app-render/after-task-async-storage.external.js"))},70406,(e,t,a)=>{t.exports=e.x("next/dist/compiled/@opentelemetry/api",()=>require("next/dist/compiled/@opentelemetry/api"))},14747,(e,t,a)=>{t.exports=e.x("path",()=>require("path"))},93695,(e,t,a)=>{t.exports=e.x("next/dist/shared/lib/no-fallback-error.external.js",()=>require("next/dist/shared/lib/no-fallback-error.external.js"))},22734,(e,t,a)=>{t.exports=e.x("fs",()=>require("fs"))},85148,(e,t,a)=>{t.exports=e.x("better-sqlite3-90e2652d1716b047",()=>require("better-sqlite3-90e2652d1716b047"))},41750,e=>{"use strict";var t=e.i(22734),a=e.i(14747),n=e.i(85148);let r=a.default.join(process.cwd(),"data"),i=a.default.join(r,"app-state.db"),s=a.default.join(r,"settings.json"),o=a.default.join(r,"groups.json"),u=a.default.join(r,"share-tokens.json"),l=a.default.join(r,"chunk-sessions.json"),d=a.default.join(r,"upload-queue.json"),p="settings-json-import-v1",c="groups-json-import-v1",E="share-tokens-json-import-v1",T="chunk-sessions-json-import-v1",h="upload-queue-json-import-v1",f="upload-queue-startup-recovery-v1",_=null;function N(e){try{if(!t.default.existsSync(e))return null;return JSON.parse(t.default.readFileSync(e,"utf-8"))}catch{return null}}function m(e,t,a,n){e.prepare(`PRAGMA table_info(${t})`).all().some(e=>e.name===a)||e.exec(`ALTER TABLE ${t} ADD COLUMN ${a} ${n}`)}function g(e,t){return!!e.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get(t)}function R(e,t){e.prepare(`
    INSERT OR REPLACE INTO schema_migrations (name, applied_at)
    VALUES (?, ?)
  `).run(t,Date.now())}e.s(["getStateDb",0,function(){var e,a;return _?_:(t.default.existsSync(r)||t.default.mkdirSync(r,{recursive:!0}),(_=new n.default(i)).pragma("journal_mode = WAL"),_.pragma("foreign_keys = ON"),_.pragma("busy_timeout = 5000"),(e=_).exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY,
      applied_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS groups (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS share_tokens (
      token TEXT PRIMARY KEY,
      target_type TEXT NOT NULL DEFAULT 'folder',
      folder_path TEXT NOT NULL,
      file_id INTEGER,
      group_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      revoked_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_share_tokens_expires_at ON share_tokens(expires_at);

    CREATE TABLE IF NOT EXISTS chunk_sessions (
      upload_id TEXT PRIMARY KEY,
      filename TEXT NOT NULL,
      path TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      original_size INTEGER NOT NULL,
      total_chunks INTEGER NOT NULL,
      chunk_size INTEGER,
      status TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS chunk_session_messages (
      upload_id TEXT NOT NULL,
      chunk_index INTEGER NOT NULL,
      message_id INTEGER NOT NULL,
      PRIMARY KEY (upload_id, chunk_index),
      FOREIGN KEY (upload_id) REFERENCES chunk_sessions(upload_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS upload_queue (
      id TEXT PRIMARY KEY,
      filename TEXT NOT NULL,
      path TEXT NOT NULL,
      size INTEGER NOT NULL,
      mime_type TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      retry_count INTEGER NOT NULL DEFAULT 0,
      error_message TEXT,
      chunk_index INTEGER,
      total_chunks INTEGER,
      upload_id TEXT,
      batch_id TEXT,
      created_at INTEGER NOT NULL,
      started_at INTEGER,
      completed_at INTEGER,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_upload_queue_status_priority_created_at
      ON upload_queue(status, priority DESC, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_upload_queue_batch_id ON upload_queue(batch_id);
    CREATE INDEX IF NOT EXISTS idx_upload_queue_status_completed_at ON upload_queue(status, completed_at);
    CREATE INDEX IF NOT EXISTS idx_upload_queue_upload_id ON upload_queue(upload_id);

    CREATE TABLE IF NOT EXISTS worker_leases (
      name TEXT PRIMARY KEY,
      holder_id TEXT NOT NULL,
      acquired_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS backup_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      status TEXT NOT NULL,
      source_group_id TEXT NOT NULL,
      target_group_ids TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      total INTEGER NOT NULL DEFAULT 0,
      copied INTEGER NOT NULL DEFAULT 0,
      skipped INTEGER NOT NULL DEFAULT 0,
      failed INTEGER NOT NULL DEFAULT 0,
      last_processed_index INTEGER NOT NULL DEFAULT 0,
      current_file TEXT NOT NULL DEFAULT '',
      next_allowed_at INTEGER,
      errors TEXT NOT NULL DEFAULT '[]',
      skipped_files TEXT NOT NULL DEFAULT '[]',
      failed_files TEXT NOT NULL DEFAULT '[]',
      targets TEXT NOT NULL DEFAULT '[]',
      updated_at INTEGER NOT NULL
    );
  `),m(e,"share_tokens","target_type","TEXT NOT NULL DEFAULT 'folder'"),m(e,"share_tokens","file_id","INTEGER"),m(e,"chunk_sessions","chunk_size","INTEGER"),!function(e){if(g(e,p))return;if(e.prepare("SELECT COUNT(*) AS count FROM app_settings").get().count>0)return R(e,p);let t=N(s);if(!t)return;let a=["botToken","notifyChatId","botReceiverEnabled"],n=e.prepare(`
    INSERT OR REPLACE INTO app_settings (key, value_json, updated_at)
    VALUES (?, ?, ?)
  `),r=Date.now();e.transaction(()=>{for(let e of a){let a=t[e];void 0!==a&&n.run(e,JSON.stringify(a),r)}R(e,p)})()}(a=_),function(e){if(g(e,c))return;if(e.prepare("SELECT COUNT(*) AS count FROM groups").get().count>0)return R(e,c);let t=N(o);if(!t?.groups?.length)return;let a=e.prepare(`
    INSERT OR REPLACE INTO groups (id, name, role, created_at, updated_at)
    VALUES (@id, @name, @role, @createdAt, @updatedAt)
  `),n=Date.now();e.transaction(()=>{for(let e of t.groups)a.run({id:e.id,name:e.name,role:e.role,createdAt:n,updatedAt:n});R(e,c)})()}(a),function(e){if(g(e,E))return;if(e.prepare("SELECT COUNT(*) AS count FROM share_tokens").get().count>0)return R(e,E);let t=N(u);if(!t?.length)return;let a=e.prepare(`
    INSERT OR REPLACE INTO share_tokens (token, target_type, folder_path, file_id, group_id, expires_at, created_at, revoked_at)
    VALUES (@token, @targetType, @folderPath, @fileId, @groupId, @expiresAt, @createdAt, NULL)
  `);e.transaction(()=>{for(let e of t)a.run({...e,targetType:e.targetType??"folder",fileId:e.fileId??null});R(e,E)})()}(a),function(e){if(g(e,T))return;let t=e.prepare("SELECT COUNT(*) AS count FROM chunk_sessions").get(),a=e.prepare("SELECT COUNT(*) AS count FROM chunk_session_messages").get();if(t.count>0||a.count>0)return R(e,T);let n=N(l);if(!n||0===Object.keys(n).length)return;let r=e.prepare(`
    INSERT OR REPLACE INTO chunk_sessions (
      upload_id, filename, path, mime_type, original_size, total_chunks, chunk_size, status, created_at, updated_at
    ) VALUES (
      @uploadId, @filename, @path, @mimeType, @originalSize, @totalChunks, @chunkSize, @status, @createdAt, @updatedAt
    )
  `),i=e.prepare(`
    INSERT OR REPLACE INTO chunk_session_messages (upload_id, chunk_index, message_id)
    VALUES (?, ?, ?)
  `);e.transaction(()=>{for(let e of Object.values(n))for(let[t,a]of(r.run({...e,chunkSize:e.chunkSize??null}),Object.entries(e.chunkMessageIds)))i.run(e.uploadId,Number(t),a);R(e,T)})()}(a),function(e){if(g(e,h))return;if(e.prepare("SELECT COUNT(*) AS count FROM upload_queue").get().count>0)return R(e,h);let t=N(d);if(!t?.length)return;let a=e.prepare(`
    INSERT OR REPLACE INTO upload_queue (
      id, filename, path, size, mime_type, priority, status, retry_count, error_message,
      chunk_index, total_chunks, upload_id, batch_id, created_at, started_at, completed_at, updated_at
    ) VALUES (
      @id, @filename, @path, @size, @mimeType, @priority, @status, @retryCount, @errorMessage,
      @chunkIndex, @totalChunks, @uploadId, @batchId, @createdAt, @startedAt, @completedAt, @updatedAt
    )
  `);e.transaction(()=>{for(let e of t)a.run({...e,updatedAt:e.completedAt??e.startedAt??e.createdAt});R(e,h)})()}(a),g(a,f)||a.transaction(()=>{a.prepare(`
      UPDATE upload_queue
      SET status = 'pending', updated_at = ?, started_at = NULL
      WHERE status IN ('processing', 'deferred')
    `).run(Date.now()),R(a,f)})(),_)}])},50377,e=>{"use strict";var t=e.i(22734),a=e.i(14747);let n=a.default.join(process.cwd(),"data"),r=a.default.join(n,"app.log");function i(e,a,i,s){var o={ts:new Date().toISOString(),level:e,module:a,message:i,...s?{meta:s}:{}};try{t.default.existsSync(n)||t.default.mkdirSync(n,{recursive:!0});try{t.default.existsSync(r)&&t.default.statSync(r).size>=0xa00000&&t.default.renameSync(r,r+".1")}catch{}t.default.appendFileSync(r,JSON.stringify(o)+"\n","utf-8")}catch{}}e.s(["createLogger",0,function(e){return{debug:(t,a)=>i("debug",e,t,a),info:(t,a)=>i("info",e,t,a),warn:(t,a)=>i("warn",e,t,a),error:(t,a)=>i("error",e,t,a)}}])},75418,e=>{"use strict";var t=e.i(89171);let a=(0,e.i(50377).createLogger)("api");e.s(["handleApiError",0,function(e,n){let r=e instanceof Error?e.message:String(e),i=e instanceof Error?e.stack:void 0;return a.error(`[${n}] Unhandled error`,{message:r,stack:i}),t.NextResponse.json({error:"Internal server error"},{status:500})}])},53452,e=>{"use strict";let t=/[<>:"|?*\x00-\x1f]/;class a extends Error{constructor(e){super(e),this.name="ValidationError"}}function n(e,n){if(!e)throw new a("absolute"===n?"Path is required":"Relative path is required");if(e.length>4096)throw new a("Path exceeds maximum length of 4096");if(e.includes("\\"))throw new a("Path must use forward slashes only");if(t.test(e))throw new a("Path contains invalid characters");if("absolute"===n){if(!e.startsWith("/"))throw new a("Path must start with /")}else if(e.startsWith("/"))throw new a("Relative path must not start with /");if(e.includes("//"))throw new a("Path contains empty segments");let r="/"===e?"/":e.replace(/\/+$/,""),i="absolute"===n?r.slice(1):r;if(""===i)return[];let s=i.split("/");for(let e of s){if(!e)throw new a("Path contains empty segments");if("."===e||".."===e)throw new a("Path contains forbidden segments")}return s}function r(e){let t=n(e,"absolute");return 0===t.length?"/":`/${t.join("/")}`}function i(e){if(!e||0===e.trim().length)throw new a("Filename is required");let t=e.trim();if(t.length>255)throw new a("Filename exceeds maximum length of 255");if(/[<>:"|?*\x00-\x1f]/.test(t))throw new a("Filename contains invalid characters");if("."===t||".."===t)throw new a("Invalid filename");if(t.includes("/")||t.includes("\\"))throw new a("Filename cannot contain path separators");return t}e.s(["ValidationError",0,a,"joinValidatedPath",0,function(e,t){let i=r(e),s=function(e){let t=n(e,"relative");if(0===t.length)throw new a("Relative path is required");return t.join("/")}(t);return"/"===i?`/${s}`:`${i}/${s}`},"sanitizeMetadata",0,function(e){let t={};for(let a of["type","filename","name","path","description","author","year","coverUrl","category","tags","isBroken","uploadId","originalFilename","originalSize","mimeType","chunkIndex","totalChunks"])a in e&&(t[a]="tags"===a?function(e){let t=Array.isArray(e)?e:"string"==typeof e?e.split(","):[],a=new Set,n=[];for(let e of t){if("string"!=typeof e)continue;let t=e.trim().replace(/\s+/g," ");if(!t)continue;let r=t.toLowerCase();a.has(r)||(a.add(r),n.push(t))}return n}(e[a]):e[a]);return t},"validateFileSize",0,function(e){if(e<0)throw new a("File size cannot be negative");if(e>0x80000000)throw new a("File size exceeds maximum of 2GB")},"validateFilename",0,i,"validateFolderName",0,function(e){if(!e||0===e.trim().length)throw new a("Folder name is required");let t=e.trim();if(t.length>255)throw new a("Folder name exceeds maximum length of 255");if(/[<>:"|?*\x00-\x1f/\\]/.test(t))throw new a("Folder name contains invalid characters");if("."===t||".."===t)throw new a("Invalid folder name");return t},"validateMetadata",0,function(e){if(void 0!==e.filename&&i(e.filename),void 0!==e.description&&"string"==typeof e.description&&e.description.length>5e3)throw new a("Description exceeds maximum length of 5000");if(void 0!==e.author&&"string"==typeof e.author&&e.author.length>500)throw new a("Author name exceeds maximum length of 500");if(void 0!==e.year&&""!==e.year){let t="string"==typeof e.year?parseInt(e.year,10):e.year;if(isNaN(t)||t<1900||t>2100)throw new a("Year must be between 1900 and 2100")}if(void 0!==e.coverUrl&&"string"==typeof e.coverUrl&&""!==e.coverUrl){if(e.coverUrl.length>2048)throw new a("Cover URL exceeds maximum length of 2048");try{new URL(e.coverUrl)}catch{throw new a("Invalid cover URL format")}}if(void 0!==e.tags){let t=Array.isArray(e.tags)?e.tags:"string"==typeof e.tags?e.tags.split(","):[];if(t.length>50)throw new a("Too many tags; maximum is 50");for(let e of t){if("string"!=typeof e)throw new a("Tags must be strings");if(e.trim().length>64)throw new a("Tag exceeds maximum length of 64")}}if(void 0!==e.isBroken&&"boolean"!=typeof e.isBroken)throw new a("Broken flag must be boolean")},"validatePath",0,r,"validateSearchQuery",0,function(e){if(!e)return"";if(e.length>500)throw new a("Search query too long");return e.trim()}])},58717,e=>{"use strict";var t=e.i(41750);function a(e,t){let a={};for(let e of t)a[e.chunk_index]=e.message_id;return{uploadId:e.upload_id,filename:e.filename,path:e.path,mimeType:e.mime_type,originalSize:e.original_size,totalChunks:e.total_chunks,...null!==e.chunk_size?{chunkSize:e.chunk_size}:{},chunkMessageIds:a,status:e.status,createdAt:e.created_at,updatedAt:e.updated_at}}function n(e){return(0,t.getStateDb)().prepare(`
    SELECT chunk_index, message_id
    FROM chunk_session_messages
    WHERE upload_id = ?
    ORDER BY chunk_index ASC
  `).all(e)}function r(e){return 0===e.length?0:Math.max(...e.map(e=>e.chunk_index))+1}function i(e){let r=(0,t.getStateDb)().prepare(`
    SELECT upload_id, filename, path, mime_type, original_size, total_chunks, chunk_size, status, created_at, updated_at
    FROM chunk_sessions
    WHERE upload_id = ?
  `).get(e);return r?a(r,n(e)):null}function s(e){let t=n(e.uploadId);return Math.max(e.totalChunks,r(t))}function o(e,t){return(void 0===t.filename||e.filename===t.filename)&&(void 0===t.path||e.path===t.path)&&(void 0===t.originalSize||e.originalSize===t.originalSize)&&(void 0===t.chunkSize||void 0===e.chunkSize||e.chunkSize===t.chunkSize)&&(void 0===t.totalChunks||s(e)===t.totalChunks)&&!0}function u(e){return n(e).map(e=>e.message_id)}e.s(["deleteSession",0,function(e){let a=(0,t.getStateDb)();a.transaction(e=>{a.prepare("DELETE FROM chunk_session_messages WHERE upload_id = ?").run(e),a.prepare("DELETE FROM chunk_sessions WHERE upload_id = ?").run(e)})(e)},"findLatestCompletedSessionChunkIds",0,function(e,a,n){let r=(0,t.getStateDb)().prepare(`
    SELECT upload_id
    FROM chunk_sessions
    WHERE filename = ? AND path = ? AND original_size = ? AND status = 'completed'
    ORDER BY updated_at DESC
    LIMIT 1
  `).get(e,a,n);if(!r)return null;let i=u(r.upload_id);return i.length>0?i:null},"findLatestResumableSession",0,function(e){for(let r of(0,t.getStateDb)().prepare(`
    SELECT upload_id, filename, path, mime_type, original_size, total_chunks, chunk_size, status, created_at, updated_at
    FROM chunk_sessions
    WHERE filename = ?
      AND path = ?
      AND original_size = ?
      AND status = 'uploading'
    ORDER BY updated_at DESC
    LIMIT 10
  `).all(e.filename,e.path,e.originalSize)){let t=a(r,n(r.upload_id));if(o(t,e))return t}return null},"getAllSessionChunkIds",0,u,"getCompletedChunkIds",0,function(e){let t=n(e.uploadId),a=Math.max(e.totalChunks,r(t)),i={};for(let e of t)i[e.chunk_index]=e.message_id;let s=[];for(let e=0;e<a;e++){let t=i[e];if(void 0===t)return null;s.push(t)}return s},"getSession",0,i,"getSessionExpectedTotalChunks",0,s,"isSessionCompatible",0,o,"markSessionCanceled",0,function(e){(0,t.getStateDb)().prepare(`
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
  `).run(Date.now(),e)},"pruneOldSessions",0,function(){let e=(0,t.getStateDb)(),a=Date.now()-6048e5;e.prepare(`
    DELETE FROM chunk_sessions
    WHERE status IN ('completed', 'failed', 'canceled') AND updated_at < ?
  `).run(a)},"recordChunk",0,function(e,a,n){let r=(0,t.getStateDb)();return r.transaction((e,t,a)=>r.prepare("SELECT 1 FROM chunk_sessions WHERE upload_id = ?").get(e)?(r.prepare(`
      INSERT OR REPLACE INTO chunk_session_messages (upload_id, chunk_index, message_id)
      VALUES (?, ?, ?)
    `).run(e,t,a),r.prepare("UPDATE chunk_sessions SET updated_at = ? WHERE upload_id = ?").run(Date.now(),e),i(e)):null)(e,a,n)},"updateSessionTotalChunks",0,function(e,a){(0,t.getStateDb)().prepare(`
    UPDATE chunk_sessions
    SET total_chunks = ?, updated_at = ?
    WHERE upload_id = ?
  `).run(a,Date.now(),e)},"upsertSession",0,function(e){let a=(0,t.getStateDb)(),n=a.prepare(`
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
  `),r=a.prepare(`
    INSERT OR REPLACE INTO chunk_session_messages (upload_id, chunk_index, message_id)
    VALUES (?, ?, ?)
  `);a.transaction(e=>{let t=Date.now();for(let[a,i]of(n.run({...e,chunkSize:e.chunkSize??null,updatedAt:t}),Object.entries(e.chunkMessageIds)))r.run(e.uploadId,Number(a),i)})(e)}])},8055,e=>{"use strict";var t=e.i(47909),a=e.i(74017),n=e.i(96250),r=e.i(59756),i=e.i(61916),s=e.i(74677),o=e.i(69741),u=e.i(16795),l=e.i(87718),d=e.i(95169),p=e.i(47587),c=e.i(66012),E=e.i(70101),T=e.i(26937),h=e.i(10372),f=e.i(93695);e.i(52474);var _=e.i(220),N=e.i(89171),m=e.i(58717),g=e.i(75418),R=e.i(53452);function L(e){if(null===e||""===e)return;let t=Number(e);if(!Number.isInteger(t)||t<0)throw new R.ValidationError("Invalid numeric session parameter");return t}function S(e){return void 0!==e.filename&&void 0!==e.path&&void 0!==e.originalSize&&void 0!==e.totalChunks}async function I(e){try{var t,a;let n,r,i,s,{searchParams:o}=new URL(e.url),u=o.get("uploadId"),l=o.get("filename"),d=o.get("path"),p=L(o.get("originalSize")),c=L(o.get("totalChunks")),E=L(o.get("chunkSize")),T={...null!==l?{filename:(0,R.validateFilename)(l)}:{},...null!==d?{path:(0,R.validatePath)(d)}:{},...void 0!==p?{originalSize:p}:{},...void 0!==c?{totalChunks:c}:{},...void 0!==E?{chunkSize:E}:{}};if(!u&&!S(T))return N.NextResponse.json({error:"uploadId or file resume signature required"},{status:400});let h=u?(0,m.getSession)(u):null,f=!!h&&(0,m.isSessionCompatible)(h,T);if((!h||!f)&&S(T)){let e=(0,m.findLatestResumableSession)(T);e&&e.uploadId!==h?.uploadId&&(h=e,f=!0)}if(!h)return N.NextResponse.json({exists:!1});return N.NextResponse.json((t=h,a=f,n=Object.keys(t.chunkMessageIds).map(Number),r=(0,m.getSessionExpectedTotalChunks)(t),i=a&&"uploading"===t.status,s="canceled"!==t.status&&a,{exists:!0,uploadId:t.uploadId,filename:t.filename,path:t.path,totalChunks:r,receivedChunks:n.length,uploadedChunkIndexes:i?n:[],status:t.status,compatible:s}))}catch(e){return(0,g.handleApiError)(e,"upload/session GET")}}e.s(["GET",0,I],61503);var A=e.i(61503);let k=new t.AppRouteRouteModule({definition:{kind:a.RouteKind.APP_ROUTE,page:"/api/upload/session/route",pathname:"/api/upload/session",filename:"route",bundlePath:""},distDir:".next",relativeProjectDir:"",resolvedPagePath:"[project]/src/app/api/upload/session/route.ts",nextConfigOutput:"standalone",userland:A,...{}}),{workAsyncStorage:O,workUnitAsyncStorage:x,serverHooks:v}=k;async function w(e,t,n){n.requestMeta&&(0,r.setRequestMeta)(e,n.requestMeta),k.isDev&&(0,r.addRequestMeta)(e,"devRequestTimingInternalsEnd",process.hrtime.bigint());let N="/api/upload/session/route";N=N.replace(/\/index$/,"")||"/";let m=await k.prepare(e,t,{srcPage:N,multiZoneDraftMode:!1});if(!m)return t.statusCode=400,t.end("Bad Request"),null==n.waitUntil||n.waitUntil.call(n,Promise.resolve()),null;let{buildId:g,params:R,nextConfig:L,parsedUrl:S,isDraftMode:I,prerenderManifest:A,routerServerContext:O,isOnDemandRevalidate:x,revalidateOnlyGenerated:v,resolvedPathname:w,clientReferenceManifest:C,serverActionsManifest:U}=m,y=(0,o.normalizeAppPath)(N),b=!!(A.dynamicRoutes[y]||A.routes[w]),D=async()=>((null==O?void 0:O.render404)?await O.render404(e,t,S,!1):t.end("This page could not be found"),null);if(b&&!I){let e=!!A.routes[w],t=A.dynamicRoutes[y];if(t&&!1===t.fallback&&!e){if(L.adapterPath)return await D();throw new f.NoFallbackError}}let F=null;!b||k.isDev||I||(F="/index"===(F=w)?"/":F);let P=!0===k.isDev||!b,X=b&&!P;U&&C&&(0,s.setManifestsSingleton)({page:N,clientReferenceManifest:C,serverActionsManifest:U});let z=e.method||"GET",q=(0,i.getTracer)(),M=q.getActiveScopeSpan(),j=!!(null==O?void 0:O.isWrappedByNextServer),G=!!(0,r.getRequestMeta)(e,"minimalMode"),H=(0,r.getRequestMeta)(e,"incrementalCache")||await k.getIncrementalCache(e,L,A,G);null==H||H.resetRequestCache(),globalThis.__incrementalCache=H;let B={params:R,previewProps:A.preview,renderOpts:{experimental:{authInterrupts:!!L.experimental.authInterrupts},cacheComponents:!!L.cacheComponents,supportsDynamicResponse:P,incrementalCache:H,cacheLifeProfiles:L.cacheLife,waitUntil:n.waitUntil,onClose:e=>{t.on("close",e)},onAfterTaskError:void 0,onInstrumentationRequestError:(t,a,n,r)=>k.onRequestError(e,t,n,r,O)},sharedContext:{buildId:g}},Y=new u.NodeNextRequest(e),W=new u.NodeNextResponse(t),K=l.NextRequestAdapter.fromNodeNextRequest(Y,(0,l.signalFromNodeResponse)(t));try{let r,s=async e=>k.handle(K,B).finally(()=>{if(!e)return;e.setAttributes({"http.status_code":t.statusCode,"next.rsc":!1});let a=q.getRootSpanAttributes();if(!a)return;if(a.get("next.span_type")!==d.BaseServerSpan.handleRequest)return void console.warn(`Unexpected root span type '${a.get("next.span_type")}'. Please report this Next.js issue https://github.com/vercel/next.js`);let n=a.get("next.route");if(n){let t=`${z} ${n}`;e.setAttributes({"next.route":n,"http.route":n,"next.span_name":t}),e.updateName(t),r&&r!==e&&(r.setAttribute("http.route",n),r.updateName(t))}else e.updateName(`${z} ${N}`)}),o=async r=>{var i,o;let u=async({previousCacheEntry:a})=>{try{if(!G&&x&&v&&!a)return t.statusCode=404,t.setHeader("x-nextjs-cache","REVALIDATED"),t.end("This page could not be found"),null;let i=await s(r);e.fetchMetrics=B.renderOpts.fetchMetrics;let o=B.renderOpts.pendingWaitUntil;o&&n.waitUntil&&(n.waitUntil(o),o=void 0);let u=B.renderOpts.collectedTags;if(!b)return await (0,c.sendResponse)(Y,W,i,B.renderOpts.pendingWaitUntil),null;{let e=await i.blob(),t=(0,E.toNodeOutgoingHttpHeaders)(i.headers);u&&(t[h.NEXT_CACHE_TAGS_HEADER]=u),!t["content-type"]&&e.type&&(t["content-type"]=e.type);let a=void 0!==B.renderOpts.collectedRevalidate&&!(B.renderOpts.collectedRevalidate>=h.INFINITE_CACHE)&&B.renderOpts.collectedRevalidate,n=void 0===B.renderOpts.collectedExpire||B.renderOpts.collectedExpire>=h.INFINITE_CACHE?void 0:B.renderOpts.collectedExpire;return{value:{kind:_.CachedRouteKind.APP_ROUTE,status:i.status,body:Buffer.from(await e.arrayBuffer()),headers:t},cacheControl:{revalidate:a,expire:n}}}}catch(t){throw(null==a?void 0:a.isStale)&&await k.onRequestError(e,t,{routerKind:"App Router",routePath:N,routeType:"route",revalidateReason:(0,p.getRevalidateReason)({isStaticGeneration:X,isOnDemandRevalidate:x})},!1,O),t}},l=await k.handleResponse({req:e,nextConfig:L,cacheKey:F,routeKind:a.RouteKind.APP_ROUTE,isFallback:!1,prerenderManifest:A,isRoutePPREnabled:!1,isOnDemandRevalidate:x,revalidateOnlyGenerated:v,responseGenerator:u,waitUntil:n.waitUntil,isMinimalMode:G});if(!b)return null;if((null==l||null==(i=l.value)?void 0:i.kind)!==_.CachedRouteKind.APP_ROUTE)throw Object.defineProperty(Error(`Invariant: app-route received invalid cache entry ${null==l||null==(o=l.value)?void 0:o.kind}`),"__NEXT_ERROR_CODE",{value:"E701",enumerable:!1,configurable:!0});G||t.setHeader("x-nextjs-cache",x?"REVALIDATED":l.isMiss?"MISS":l.isStale?"STALE":"HIT"),I&&t.setHeader("Cache-Control","private, no-cache, no-store, max-age=0, must-revalidate");let d=(0,E.fromNodeOutgoingHttpHeaders)(l.value.headers);return G&&b||d.delete(h.NEXT_CACHE_TAGS_HEADER),!l.cacheControl||t.getHeader("Cache-Control")||d.get("Cache-Control")||d.set("Cache-Control",(0,T.getCacheControlHeader)(l.cacheControl)),await (0,c.sendResponse)(Y,W,new Response(l.value.body,{headers:d,status:l.value.status||200})),null};j&&M?await o(M):(r=q.getActiveScopeSpan(),await q.withPropagatedContext(e.headers,()=>q.trace(d.BaseServerSpan.handleRequest,{spanName:`${z} ${N}`,kind:i.SpanKind.SERVER,attributes:{"http.method":z,"http.target":e.url}},o),void 0,!j))}catch(t){if(t instanceof f.NoFallbackError||await k.onRequestError(e,t,{routerKind:"App Router",routePath:y,routeType:"route",revalidateReason:(0,p.getRevalidateReason)({isStaticGeneration:X,isOnDemandRevalidate:x})},!1,O),b)throw t;return await (0,c.sendResponse)(Y,W,new Response(null,{status:500})),null}}e.s(["handler",0,w,"patchFetch",0,function(){return(0,n.patchFetch)({workAsyncStorage:O,workUnitAsyncStorage:x})},"routeModule",0,k,"serverHooks",0,v,"workAsyncStorage",0,O,"workUnitAsyncStorage",0,x],8055)}];

//# sourceMappingURL=%5Broot-of-the-server%5D__0tj_-mb._.js.map