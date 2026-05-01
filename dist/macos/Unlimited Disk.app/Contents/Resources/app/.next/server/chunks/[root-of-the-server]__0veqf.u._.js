module.exports=[53452,e=>{"use strict";let t=/[<>:"|?*\x00-\x1f]/;class r extends Error{constructor(e){super(e),this.name="ValidationError"}}function a(e,a){if(!e)throw new r("absolute"===a?"Path is required":"Relative path is required");if(e.length>4096)throw new r("Path exceeds maximum length of 4096");if(e.includes("\\"))throw new r("Path must use forward slashes only");if(t.test(e))throw new r("Path contains invalid characters");if("absolute"===a){if(!e.startsWith("/"))throw new r("Path must start with /")}else if(e.startsWith("/"))throw new r("Relative path must not start with /");if(e.includes("//"))throw new r("Path contains empty segments");let n="/"===e?"/":e.replace(/\/+$/,""),i="absolute"===a?n.slice(1):n;if(""===i)return[];let s=i.split("/");for(let e of s){if(!e)throw new r("Path contains empty segments");if("."===e||".."===e)throw new r("Path contains forbidden segments")}return s}function n(e){let t=a(e,"absolute");return 0===t.length?"/":`/${t.join("/")}`}function i(e){if(!e||0===e.trim().length)throw new r("Filename is required");let t=e.trim();if(t.length>255)throw new r("Filename exceeds maximum length of 255");if(/[<>:"|?*\x00-\x1f]/.test(t))throw new r("Filename contains invalid characters");if("."===t||".."===t)throw new r("Invalid filename");if(t.includes("/")||t.includes("\\"))throw new r("Filename cannot contain path separators");return t}e.s(["ValidationError",0,r,"joinValidatedPath",0,function(e,t){let i=n(e),s=function(e){let t=a(e,"relative");if(0===t.length)throw new r("Relative path is required");return t.join("/")}(t);return"/"===i?`/${s}`:`${i}/${s}`},"sanitizeMetadata",0,function(e){let t={};for(let r of["type","filename","name","path","description","author","year","coverUrl","category","uploadId","originalFilename","originalSize","mimeType","chunkIndex","totalChunks"])r in e&&(t[r]=e[r]);return t},"validateFileSize",0,function(e){if(e<0)throw new r("File size cannot be negative");if(e>0x80000000)throw new r("File size exceeds maximum of 2GB")},"validateFilename",0,i,"validateFolderName",0,function(e){if(!e||0===e.trim().length)throw new r("Folder name is required");let t=e.trim();if(t.length>255)throw new r("Folder name exceeds maximum length of 255");if(/[<>:"|?*\x00-\x1f/\\]/.test(t))throw new r("Folder name contains invalid characters");if("."===t||".."===t)throw new r("Invalid folder name");return t},"validateMetadata",0,function(e){if(void 0!==e.filename&&i(e.filename),void 0!==e.description&&"string"==typeof e.description&&e.description.length>5e3)throw new r("Description exceeds maximum length of 5000");if(void 0!==e.author&&"string"==typeof e.author&&e.author.length>500)throw new r("Author name exceeds maximum length of 500");if(void 0!==e.year&&""!==e.year){let t="string"==typeof e.year?parseInt(e.year,10):e.year;if(isNaN(t)||t<1900||t>2100)throw new r("Year must be between 1900 and 2100")}if(void 0!==e.coverUrl&&"string"==typeof e.coverUrl&&""!==e.coverUrl){if(e.coverUrl.length>2048)throw new r("Cover URL exceeds maximum length of 2048");try{new URL(e.coverUrl)}catch{throw new r("Invalid cover URL format")}}},"validatePath",0,n,"validateSearchQuery",0,function(e){if(!e)return"";if(e.length>500)throw new r("Search query too long");return e.trim()}])},18622,(e,t,r)=>{t.exports=e.x("next/dist/compiled/next-server/app-page-turbo.runtime.prod.js",()=>require("next/dist/compiled/next-server/app-page-turbo.runtime.prod.js"))},32319,(e,t,r)=>{t.exports=e.x("next/dist/server/app-render/work-unit-async-storage.external.js",()=>require("next/dist/server/app-render/work-unit-async-storage.external.js"))},56704,(e,t,r)=>{t.exports=e.x("next/dist/server/app-render/work-async-storage.external.js",()=>require("next/dist/server/app-render/work-async-storage.external.js"))},24725,(e,t,r)=>{t.exports=e.x("next/dist/server/app-render/after-task-async-storage.external.js",()=>require("next/dist/server/app-render/after-task-async-storage.external.js"))},14747,(e,t,r)=>{t.exports=e.x("path",()=>require("path"))},70406,(e,t,r)=>{t.exports=e.x("next/dist/compiled/@opentelemetry/api",()=>require("next/dist/compiled/@opentelemetry/api"))},93695,(e,t,r)=>{t.exports=e.x("next/dist/shared/lib/no-fallback-error.external.js",()=>require("next/dist/shared/lib/no-fallback-error.external.js"))},22734,(e,t,r)=>{t.exports=e.x("fs",()=>require("fs"))},85148,(e,t,r)=>{t.exports=e.x("better-sqlite3-90e2652d1716b047",()=>require("better-sqlite3-90e2652d1716b047"))},41750,e=>{"use strict";var t=e.i(22734),r=e.i(14747),a=e.i(85148);let n=r.default.join(process.cwd(),"data"),i=r.default.join(n,"app-state.db"),s=r.default.join(n,"settings.json"),o=r.default.join(n,"groups.json"),l=r.default.join(n,"share-tokens.json"),u=r.default.join(n,"chunk-sessions.json"),d=r.default.join(n,"upload-queue.json"),p="settings-json-import-v1",c="groups-json-import-v1",E="share-tokens-json-import-v1",T="chunk-sessions-json-import-v1",f="upload-queue-json-import-v1",N="upload-queue-startup-recovery-v1",h=null;function g(e){try{if(!t.default.existsSync(e))return null;return JSON.parse(t.default.readFileSync(e,"utf-8"))}catch{return null}}function m(e,t,r,a){e.prepare(`PRAGMA table_info(${t})`).all().some(e=>e.name===r)||e.exec(`ALTER TABLE ${t} ADD COLUMN ${r} ${a}`)}function _(e,t){return!!e.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get(t)}function R(e,t){e.prepare(`
    INSERT OR REPLACE INTO schema_migrations (name, applied_at)
    VALUES (?, ?)
  `).run(t,Date.now())}e.s(["getStateDb",0,function(){var e,r;return h?h:(t.default.existsSync(n)||t.default.mkdirSync(n,{recursive:!0}),(h=new a.default(i)).pragma("journal_mode = WAL"),h.pragma("foreign_keys = ON"),h.pragma("busy_timeout = 5000"),(e=h).exec(`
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
  `),m(e,"share_tokens","target_type","TEXT NOT NULL DEFAULT 'folder'"),m(e,"share_tokens","file_id","INTEGER"),m(e,"chunk_sessions","chunk_size","INTEGER"),!function(e){if(_(e,p))return;if(e.prepare("SELECT COUNT(*) AS count FROM app_settings").get().count>0)return R(e,p);let t=g(s);if(!t)return;let r=["botToken","notifyChatId","botReceiverEnabled"],a=e.prepare(`
    INSERT OR REPLACE INTO app_settings (key, value_json, updated_at)
    VALUES (?, ?, ?)
  `),n=Date.now();e.transaction(()=>{for(let e of r){let r=t[e];void 0!==r&&a.run(e,JSON.stringify(r),n)}R(e,p)})()}(r=h),function(e){if(_(e,c))return;if(e.prepare("SELECT COUNT(*) AS count FROM groups").get().count>0)return R(e,c);let t=g(o);if(!t?.groups?.length)return;let r=e.prepare(`
    INSERT OR REPLACE INTO groups (id, name, role, created_at, updated_at)
    VALUES (@id, @name, @role, @createdAt, @updatedAt)
  `),a=Date.now();e.transaction(()=>{for(let e of t.groups)r.run({id:e.id,name:e.name,role:e.role,createdAt:a,updatedAt:a});R(e,c)})()}(r),function(e){if(_(e,E))return;if(e.prepare("SELECT COUNT(*) AS count FROM share_tokens").get().count>0)return R(e,E);let t=g(l);if(!t?.length)return;let r=e.prepare(`
    INSERT OR REPLACE INTO share_tokens (token, target_type, folder_path, file_id, group_id, expires_at, created_at, revoked_at)
    VALUES (@token, @targetType, @folderPath, @fileId, @groupId, @expiresAt, @createdAt, NULL)
  `);e.transaction(()=>{for(let e of t)r.run({...e,targetType:e.targetType??"folder",fileId:e.fileId??null});R(e,E)})()}(r),function(e){if(_(e,T))return;let t=e.prepare("SELECT COUNT(*) AS count FROM chunk_sessions").get(),r=e.prepare("SELECT COUNT(*) AS count FROM chunk_session_messages").get();if(t.count>0||r.count>0)return R(e,T);let a=g(u);if(!a||0===Object.keys(a).length)return;let n=e.prepare(`
    INSERT OR REPLACE INTO chunk_sessions (
      upload_id, filename, path, mime_type, original_size, total_chunks, chunk_size, status, created_at, updated_at
    ) VALUES (
      @uploadId, @filename, @path, @mimeType, @originalSize, @totalChunks, @chunkSize, @status, @createdAt, @updatedAt
    )
  `),i=e.prepare(`
    INSERT OR REPLACE INTO chunk_session_messages (upload_id, chunk_index, message_id)
    VALUES (?, ?, ?)
  `);e.transaction(()=>{for(let e of Object.values(a))for(let[t,r]of(n.run({...e,chunkSize:e.chunkSize??null}),Object.entries(e.chunkMessageIds)))i.run(e.uploadId,Number(t),r);R(e,T)})()}(r),function(e){if(_(e,f))return;if(e.prepare("SELECT COUNT(*) AS count FROM upload_queue").get().count>0)return R(e,f);let t=g(d);if(!t?.length)return;let r=e.prepare(`
    INSERT OR REPLACE INTO upload_queue (
      id, filename, path, size, mime_type, priority, status, retry_count, error_message,
      chunk_index, total_chunks, upload_id, batch_id, created_at, started_at, completed_at, updated_at
    ) VALUES (
      @id, @filename, @path, @size, @mimeType, @priority, @status, @retryCount, @errorMessage,
      @chunkIndex, @totalChunks, @uploadId, @batchId, @createdAt, @startedAt, @completedAt, @updatedAt
    )
  `);e.transaction(()=>{for(let e of t)r.run({...e,updatedAt:e.completedAt??e.startedAt??e.createdAt});R(e,f)})()}(r),_(r,N)||r.transaction(()=>{r.prepare(`
      UPDATE upload_queue
      SET status = 'pending', updated_at = ?, started_at = NULL
      WHERE status IN ('processing', 'deferred')
    `).run(Date.now()),R(r,N)})(),h)}])},85140,e=>{"use strict";var t=e.i(41750);function r(){let e=(0,t.getStateDb)().prepare(`
    SELECT id, name, role
    FROM groups
    ORDER BY CASE WHEN role = 'active' THEN 0 ELSE 1 END, name ASC, id ASC
  `).all();if(0===e.length){let e;return{groups:(e=process.env.TELEGRAM_GROUP_ID)?[{id:e,name:"Default",role:"active"}]:[]}}return{groups:e}}e.s(["getActiveGroupId",0,function(){let{groups:e}=r(),t=e.find(e=>"active"===e.role);if(!t)throw Error("No active group configured");return t.id},"loadGroups",0,r,"saveGroups",0,function(e){let r=(0,t.getStateDb)(),a=r.prepare("DELETE FROM groups"),n=r.prepare(`
    INSERT INTO groups (id, name, role, created_at, updated_at)
    VALUES (@id, @name, @role, @createdAt, @updatedAt)
  `);r.transaction(e=>{a.run();let t=Date.now();for(let r of e.groups)n.run({id:r.id,name:r.name,role:r.role,createdAt:t,updatedAt:t})})(e)}])},24361,(e,t,r)=>{t.exports=e.x("util",()=>require("util"))},54799,(e,t,r)=>{t.exports=e.x("crypto",()=>require("crypto"))},38068,e=>{"use strict";var t=e.i(93993),r=e.i(706);let a=Number(process.env.TELEGRAM_API_ID),n=process.env.TELEGRAM_API_HASH,i=process.env.TELEGRAM_SESSION,s=null,o=null,l=async()=>s?(s.connected||await s.connect(),s):o||(o=(async()=>{if(!a||!n)throw Error("Missing Telegram API credentials. Please check .env.local");if(!i)throw Error("Missing TELEGRAM_SESSION. Please run `node src/scripts/login.js` to authenticate with your phone number and generate a session string.");let e=new r.StringSession(i),o=new t.TelegramClient(e,a,n,{connectionRetries:5});if(await o.connect(),!await o.checkAuthorization())throw Error("The session string is invalid or expired. Please re-run the login script.");return await o.getDialogs({limit:500}),s=o,o})());e.s(["getTelegramClient",0,l])},50377,e=>{"use strict";var t=e.i(22734),r=e.i(14747);let a=r.default.join(process.cwd(),"data"),n=r.default.join(a,"app.log");function i(e,r,i,s){var o={ts:new Date().toISOString(),level:e,module:r,message:i,...s?{meta:s}:{}};try{t.default.existsSync(a)||t.default.mkdirSync(a,{recursive:!0});try{t.default.existsSync(n)&&t.default.statSync(n).size>=0xa00000&&t.default.renameSync(n,n+".1")}catch{}t.default.appendFileSync(n,JSON.stringify(o)+"\n","utf-8")}catch{}}e.s(["createLogger",0,function(e){return{debug:(t,r)=>i("debug",e,t,r),info:(t,r)=>i("info",e,t,r),warn:(t,r)=>i("warn",e,t,r),error:(t,r)=>i("error",e,t,r)}}])},26648,e=>{"use strict";let t=null,r=new Map,a=null;e.s(["addCachedMessages",0,function(e){t&&(t.messages=[...e,...t.messages],t.totalCount+=e.length,t.timestamp=Date.now())},"invalidateMessageCache",0,function(){t=null,r.clear(),a&&(clearInterval(a),a=null)},"updateCachedMessages",0,function(e){if(!t)return;let r=new Set(e.map(e=>e.id));t.messages=t.messages.map(t=>r.has(t.id)&&e.find(e=>e.id===t.id)||t),t.timestamp=Date.now()}])},38776,e=>{"use strict";var t=e.i(47909),r=e.i(74017),a=e.i(96250),n=e.i(59756),i=e.i(61916),s=e.i(74677),o=e.i(69741),l=e.i(16795),u=e.i(87718),d=e.i(95169),p=e.i(47587),c=e.i(66012),E=e.i(70101),T=e.i(26937),f=e.i(10372),N=e.i(93695);e.i(52474);var h=e.i(220),g=e.i(89171),m=e.i(38068),_=e.i(93993),R=e.i(26648),L=e.i(53452),A=e.i(85140);let I=(0,e.i(50377).createLogger)("metadata");async function O(e){try{let{id:t,ids:r,...a}=await e.json(),n=(0,A.getActiveGroupId)(),i=r||(t?[t]:[]);if(0===i.length)return g.NextResponse.json({error:"Missing required params"},{status:400});(0,L.validateMetadata)(a);let s=(0,L.sanitizeMetadata)(a),o=await (0,m.getTelegramClient)(),l=await o.getMessages(n,{ids:i}),u=[];for(let e of l){let t={};try{e.message&&(t=JSON.parse(e.message))}catch(e){}let r=JSON.stringify(t);t.uploadId&&s.filename&&(s.originalFilename=s.filename),Object.assign(t,s);let a=JSON.stringify(t);if(r!==a)try{await o.invoke(new _.Api.messages.EditMessage({peer:n,id:e.id,message:a}));let t={...e,message:a};u.push(t)}catch(t){if((t instanceof Error?t.message:String(t)).includes("MESSAGE_NOT_MODIFIED"))I.info(`Message ${e.id} not modified, skipping`);else throw t}}return u.length>0&&(0,R.updateCachedMessages)(u),g.NextResponse.json({success:!0})}catch(t){if(t instanceof L.ValidationError)return g.NextResponse.json({error:t.message},{status:400});I.error("Error updating metadata",{message:t instanceof Error?t.message:String(t)});let e=t instanceof Error?t.message:"Unknown error";return g.NextResponse.json({error:e},{status:500})}}e.s(["POST",0,O],48191);var w=e.i(48191);let S=new t.AppRouteRouteModule({definition:{kind:r.RouteKind.APP_ROUTE,page:"/api/metadata/route",pathname:"/api/metadata",filename:"route",bundlePath:""},distDir:".next",relativeProjectDir:"",resolvedPagePath:"[project]/src/app/api/metadata/route.ts",nextConfigOutput:"standalone",userland:w,...{}}),{workAsyncStorage:x,workUnitAsyncStorage:v,serverHooks:U}=S;async function y(e,t,a){a.requestMeta&&(0,n.setRequestMeta)(e,a.requestMeta),S.isDev&&(0,n.addRequestMeta)(e,"devRequestTimingInternalsEnd",process.hrtime.bigint());let g="/api/metadata/route";g=g.replace(/\/index$/,"")||"/";let m=await S.prepare(e,t,{srcPage:g,multiZoneDraftMode:!1});if(!m)return t.statusCode=400,t.end("Bad Request"),null==a.waitUntil||a.waitUntil.call(a,Promise.resolve()),null;let{buildId:_,params:R,nextConfig:L,parsedUrl:A,isDraftMode:I,prerenderManifest:O,routerServerContext:w,isOnDemandRevalidate:x,revalidateOnlyGenerated:v,resolvedPathname:U,clientReferenceManifest:y,serverActionsManifest:C}=m,k=(0,o.normalizeAppPath)(g),b=!!(O.dynamicRoutes[k]||O.routes[U]),F=async()=>((null==w?void 0:w.render404)?await w.render404(e,t,A,!1):t.end("This page could not be found"),null);if(b&&!I){let e=!!O.routes[U],t=O.dynamicRoutes[k];if(t&&!1===t.fallback&&!e){if(L.adapterPath)return await F();throw new N.NoFallbackError}}let P=null;!b||S.isDev||I||(P="/index"===(P=U)?"/":P);let D=!0===S.isDev||!b,M=b&&!D;C&&y&&(0,s.setManifestsSingleton)({page:g,clientReferenceManifest:y,serverActionsManifest:C});let X=e.method||"GET",q=(0,i.getTracer)(),G=q.getActiveScopeSpan(),j=!!(null==w?void 0:w.isWrappedByNextServer),H=!!(0,n.getRequestMeta)(e,"minimalMode"),z=(0,n.getRequestMeta)(e,"incrementalCache")||await S.getIncrementalCache(e,L,O,H);null==z||z.resetRequestCache(),globalThis.__incrementalCache=z;let Y={params:R,previewProps:O.preview,renderOpts:{experimental:{authInterrupts:!!L.experimental.authInterrupts},cacheComponents:!!L.cacheComponents,supportsDynamicResponse:D,incrementalCache:z,cacheLifeProfiles:L.cacheLife,waitUntil:a.waitUntil,onClose:e=>{t.on("close",e)},onAfterTaskError:void 0,onInstrumentationRequestError:(t,r,a,n)=>S.onRequestError(e,t,a,n,w)},sharedContext:{buildId:_}},K=new l.NodeNextRequest(e),$=new l.NodeNextResponse(t),B=u.NextRequestAdapter.fromNodeNextRequest(K,(0,u.signalFromNodeResponse)(t));try{let n,s=async e=>S.handle(B,Y).finally(()=>{if(!e)return;e.setAttributes({"http.status_code":t.statusCode,"next.rsc":!1});let r=q.getRootSpanAttributes();if(!r)return;if(r.get("next.span_type")!==d.BaseServerSpan.handleRequest)return void console.warn(`Unexpected root span type '${r.get("next.span_type")}'. Please report this Next.js issue https://github.com/vercel/next.js`);let a=r.get("next.route");if(a){let t=`${X} ${a}`;e.setAttributes({"next.route":a,"http.route":a,"next.span_name":t}),e.updateName(t),n&&n!==e&&(n.setAttribute("http.route",a),n.updateName(t))}else e.updateName(`${X} ${g}`)}),o=async n=>{var i,o;let l=async({previousCacheEntry:r})=>{try{if(!H&&x&&v&&!r)return t.statusCode=404,t.setHeader("x-nextjs-cache","REVALIDATED"),t.end("This page could not be found"),null;let i=await s(n);e.fetchMetrics=Y.renderOpts.fetchMetrics;let o=Y.renderOpts.pendingWaitUntil;o&&a.waitUntil&&(a.waitUntil(o),o=void 0);let l=Y.renderOpts.collectedTags;if(!b)return await (0,c.sendResponse)(K,$,i,Y.renderOpts.pendingWaitUntil),null;{let e=await i.blob(),t=(0,E.toNodeOutgoingHttpHeaders)(i.headers);l&&(t[f.NEXT_CACHE_TAGS_HEADER]=l),!t["content-type"]&&e.type&&(t["content-type"]=e.type);let r=void 0!==Y.renderOpts.collectedRevalidate&&!(Y.renderOpts.collectedRevalidate>=f.INFINITE_CACHE)&&Y.renderOpts.collectedRevalidate,a=void 0===Y.renderOpts.collectedExpire||Y.renderOpts.collectedExpire>=f.INFINITE_CACHE?void 0:Y.renderOpts.collectedExpire;return{value:{kind:h.CachedRouteKind.APP_ROUTE,status:i.status,body:Buffer.from(await e.arrayBuffer()),headers:t},cacheControl:{revalidate:r,expire:a}}}}catch(t){throw(null==r?void 0:r.isStale)&&await S.onRequestError(e,t,{routerKind:"App Router",routePath:g,routeType:"route",revalidateReason:(0,p.getRevalidateReason)({isStaticGeneration:M,isOnDemandRevalidate:x})},!1,w),t}},u=await S.handleResponse({req:e,nextConfig:L,cacheKey:P,routeKind:r.RouteKind.APP_ROUTE,isFallback:!1,prerenderManifest:O,isRoutePPREnabled:!1,isOnDemandRevalidate:x,revalidateOnlyGenerated:v,responseGenerator:l,waitUntil:a.waitUntil,isMinimalMode:H});if(!b)return null;if((null==u||null==(i=u.value)?void 0:i.kind)!==h.CachedRouteKind.APP_ROUTE)throw Object.defineProperty(Error(`Invariant: app-route received invalid cache entry ${null==u||null==(o=u.value)?void 0:o.kind}`),"__NEXT_ERROR_CODE",{value:"E701",enumerable:!1,configurable:!0});H||t.setHeader("x-nextjs-cache",x?"REVALIDATED":u.isMiss?"MISS":u.isStale?"STALE":"HIT"),I&&t.setHeader("Cache-Control","private, no-cache, no-store, max-age=0, must-revalidate");let d=(0,E.fromNodeOutgoingHttpHeaders)(u.value.headers);return H&&b||d.delete(f.NEXT_CACHE_TAGS_HEADER),!u.cacheControl||t.getHeader("Cache-Control")||d.get("Cache-Control")||d.set("Cache-Control",(0,T.getCacheControlHeader)(u.cacheControl)),await (0,c.sendResponse)(K,$,new Response(u.value.body,{headers:d,status:u.value.status||200})),null};j&&G?await o(G):(n=q.getActiveScopeSpan(),await q.withPropagatedContext(e.headers,()=>q.trace(d.BaseServerSpan.handleRequest,{spanName:`${X} ${g}`,kind:i.SpanKind.SERVER,attributes:{"http.method":X,"http.target":e.url}},o),void 0,!j))}catch(t){if(t instanceof N.NoFallbackError||await S.onRequestError(e,t,{routerKind:"App Router",routePath:k,routeType:"route",revalidateReason:(0,p.getRevalidateReason)({isStaticGeneration:M,isOnDemandRevalidate:x})},!1,w),b)throw t;return await (0,c.sendResponse)(K,$,new Response(null,{status:500})),null}}e.s(["handler",0,y,"patchFetch",0,function(){return(0,a.patchFetch)({workAsyncStorage:x,workUnitAsyncStorage:v})},"routeModule",0,S,"serverHooks",0,U,"workAsyncStorage",0,x,"workUnitAsyncStorage",0,v],38776)}];

//# sourceMappingURL=%5Broot-of-the-server%5D__0veqf.u._.js.map