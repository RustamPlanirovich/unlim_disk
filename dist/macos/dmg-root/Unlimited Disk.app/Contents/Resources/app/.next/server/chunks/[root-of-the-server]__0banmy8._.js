module.exports=[54799,(e,t,r)=>{t.exports=e.x("crypto",()=>require("crypto"))},18622,(e,t,r)=>{t.exports=e.x("next/dist/compiled/next-server/app-page-turbo.runtime.prod.js",()=>require("next/dist/compiled/next-server/app-page-turbo.runtime.prod.js"))},32319,(e,t,r)=>{t.exports=e.x("next/dist/server/app-render/work-unit-async-storage.external.js",()=>require("next/dist/server/app-render/work-unit-async-storage.external.js"))},56704,(e,t,r)=>{t.exports=e.x("next/dist/server/app-render/work-async-storage.external.js",()=>require("next/dist/server/app-render/work-async-storage.external.js"))},24725,(e,t,r)=>{t.exports=e.x("next/dist/server/app-render/after-task-async-storage.external.js",()=>require("next/dist/server/app-render/after-task-async-storage.external.js"))},70406,(e,t,r)=>{t.exports=e.x("next/dist/compiled/@opentelemetry/api",()=>require("next/dist/compiled/@opentelemetry/api"))},14747,(e,t,r)=>{t.exports=e.x("path",()=>require("path"))},93695,(e,t,r)=>{t.exports=e.x("next/dist/shared/lib/no-fallback-error.external.js",()=>require("next/dist/shared/lib/no-fallback-error.external.js"))},22734,(e,t,r)=>{t.exports=e.x("fs",()=>require("fs"))},85148,(e,t,r)=>{t.exports=e.x("better-sqlite3-90e2652d1716b047",()=>require("better-sqlite3-90e2652d1716b047"))},41750,e=>{"use strict";var t=e.i(22734),r=e.i(14747),a=e.i(85148);let n=r.default.join(process.cwd(),"data"),i=r.default.join(n,"app-state.db"),o=r.default.join(n,"settings.json"),s=r.default.join(n,"groups.json"),u=r.default.join(n,"share-tokens.json"),l=r.default.join(n,"chunk-sessions.json"),d=r.default.join(n,"upload-queue.json"),p="settings-json-import-v1",c="groups-json-import-v1",E="share-tokens-json-import-v1",T="chunk-sessions-json-import-v1",f="upload-queue-json-import-v1",h="upload-queue-startup-recovery-v1",N=null;function _(e){try{if(!t.default.existsSync(e))return null;return JSON.parse(t.default.readFileSync(e,"utf-8"))}catch{return null}}function g(e,t,r,a){e.prepare(`PRAGMA table_info(${t})`).all().some(e=>e.name===r)||e.exec(`ALTER TABLE ${t} ADD COLUMN ${r} ${a}`)}function R(e,t){return!!e.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get(t)}function m(e,t){e.prepare(`
    INSERT OR REPLACE INTO schema_migrations (name, applied_at)
    VALUES (?, ?)
  `).run(t,Date.now())}e.s(["getStateDb",0,function(){var e,r;return N?N:(t.default.existsSync(n)||t.default.mkdirSync(n,{recursive:!0}),(N=new a.default(i)).pragma("journal_mode = WAL"),N.pragma("foreign_keys = ON"),N.pragma("busy_timeout = 5000"),(e=N).exec(`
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
  `),g(e,"share_tokens","target_type","TEXT NOT NULL DEFAULT 'folder'"),g(e,"share_tokens","file_id","INTEGER"),g(e,"chunk_sessions","chunk_size","INTEGER"),!function(e){if(R(e,p))return;if(e.prepare("SELECT COUNT(*) AS count FROM app_settings").get().count>0)return m(e,p);let t=_(o);if(!t)return;let r=["botToken","notifyChatId","botReceiverEnabled"],a=e.prepare(`
    INSERT OR REPLACE INTO app_settings (key, value_json, updated_at)
    VALUES (?, ?, ?)
  `),n=Date.now();e.transaction(()=>{for(let e of r){let r=t[e];void 0!==r&&a.run(e,JSON.stringify(r),n)}m(e,p)})()}(r=N),function(e){if(R(e,c))return;if(e.prepare("SELECT COUNT(*) AS count FROM groups").get().count>0)return m(e,c);let t=_(s);if(!t?.groups?.length)return;let r=e.prepare(`
    INSERT OR REPLACE INTO groups (id, name, role, created_at, updated_at)
    VALUES (@id, @name, @role, @createdAt, @updatedAt)
  `),a=Date.now();e.transaction(()=>{for(let e of t.groups)r.run({id:e.id,name:e.name,role:e.role,createdAt:a,updatedAt:a});m(e,c)})()}(r),function(e){if(R(e,E))return;if(e.prepare("SELECT COUNT(*) AS count FROM share_tokens").get().count>0)return m(e,E);let t=_(u);if(!t?.length)return;let r=e.prepare(`
    INSERT OR REPLACE INTO share_tokens (token, target_type, folder_path, file_id, group_id, expires_at, created_at, revoked_at)
    VALUES (@token, @targetType, @folderPath, @fileId, @groupId, @expiresAt, @createdAt, NULL)
  `);e.transaction(()=>{for(let e of t)r.run({...e,targetType:e.targetType??"folder",fileId:e.fileId??null});m(e,E)})()}(r),function(e){if(R(e,T))return;let t=e.prepare("SELECT COUNT(*) AS count FROM chunk_sessions").get(),r=e.prepare("SELECT COUNT(*) AS count FROM chunk_session_messages").get();if(t.count>0||r.count>0)return m(e,T);let a=_(l);if(!a||0===Object.keys(a).length)return;let n=e.prepare(`
    INSERT OR REPLACE INTO chunk_sessions (
      upload_id, filename, path, mime_type, original_size, total_chunks, chunk_size, status, created_at, updated_at
    ) VALUES (
      @uploadId, @filename, @path, @mimeType, @originalSize, @totalChunks, @chunkSize, @status, @createdAt, @updatedAt
    )
  `),i=e.prepare(`
    INSERT OR REPLACE INTO chunk_session_messages (upload_id, chunk_index, message_id)
    VALUES (?, ?, ?)
  `);e.transaction(()=>{for(let e of Object.values(a))for(let[t,r]of(n.run({...e,chunkSize:e.chunkSize??null}),Object.entries(e.chunkMessageIds)))i.run(e.uploadId,Number(t),r);m(e,T)})()}(r),function(e){if(R(e,f))return;if(e.prepare("SELECT COUNT(*) AS count FROM upload_queue").get().count>0)return m(e,f);let t=_(d);if(!t?.length)return;let r=e.prepare(`
    INSERT OR REPLACE INTO upload_queue (
      id, filename, path, size, mime_type, priority, status, retry_count, error_message,
      chunk_index, total_chunks, upload_id, batch_id, created_at, started_at, completed_at, updated_at
    ) VALUES (
      @id, @filename, @path, @size, @mimeType, @priority, @status, @retryCount, @errorMessage,
      @chunkIndex, @totalChunks, @uploadId, @batchId, @createdAt, @startedAt, @completedAt, @updatedAt
    )
  `);e.transaction(()=>{for(let e of t)r.run({...e,updatedAt:e.completedAt??e.startedAt??e.createdAt});m(e,f)})()}(r),R(r,h)||r.transaction(()=>{r.prepare(`
      UPDATE upload_queue
      SET status = 'pending', updated_at = ?, started_at = NULL
      WHERE status IN ('processing', 'deferred')
    `).run(Date.now()),m(r,h)})(),N)}])},85140,e=>{"use strict";var t=e.i(41750);function r(){let e=(0,t.getStateDb)().prepare(`
    SELECT id, name, role
    FROM groups
    ORDER BY CASE WHEN role = 'active' THEN 0 ELSE 1 END, name ASC, id ASC
  `).all();if(0===e.length){let e;return{groups:(e=process.env.TELEGRAM_GROUP_ID)?[{id:e,name:"Default",role:"active"}]:[]}}return{groups:e}}e.s(["getActiveGroupId",0,function(){let{groups:e}=r(),t=e.find(e=>"active"===e.role);if(!t)throw Error("No active group configured");return t.id},"loadGroups",0,r,"saveGroups",0,function(e){let r=(0,t.getStateDb)(),a=r.prepare("DELETE FROM groups"),n=r.prepare(`
    INSERT INTO groups (id, name, role, created_at, updated_at)
    VALUES (@id, @name, @role, @createdAt, @updatedAt)
  `);r.transaction(e=>{a.run();let t=Date.now();for(let r of e.groups)n.run({id:r.id,name:r.name,role:r.role,createdAt:t,updatedAt:t})})(e)}])},53452,e=>{"use strict";let t=/[<>:"|?*\x00-\x1f]/;class r extends Error{constructor(e){super(e),this.name="ValidationError"}}function a(e,a){if(!e)throw new r("absolute"===a?"Path is required":"Relative path is required");if(e.length>4096)throw new r("Path exceeds maximum length of 4096");if(e.includes("\\"))throw new r("Path must use forward slashes only");if(t.test(e))throw new r("Path contains invalid characters");if("absolute"===a){if(!e.startsWith("/"))throw new r("Path must start with /")}else if(e.startsWith("/"))throw new r("Relative path must not start with /");if(e.includes("//"))throw new r("Path contains empty segments");let n="/"===e?"/":e.replace(/\/+$/,""),i="absolute"===a?n.slice(1):n;if(""===i)return[];let o=i.split("/");for(let e of o){if(!e)throw new r("Path contains empty segments");if("."===e||".."===e)throw new r("Path contains forbidden segments")}return o}function n(e){let t=a(e,"absolute");return 0===t.length?"/":`/${t.join("/")}`}function i(e){if(!e||0===e.trim().length)throw new r("Filename is required");let t=e.trim();if(t.length>255)throw new r("Filename exceeds maximum length of 255");if(/[<>:"|?*\x00-\x1f]/.test(t))throw new r("Filename contains invalid characters");if("."===t||".."===t)throw new r("Invalid filename");if(t.includes("/")||t.includes("\\"))throw new r("Filename cannot contain path separators");return t}e.s(["ValidationError",0,r,"joinValidatedPath",0,function(e,t){let i=n(e),o=function(e){let t=a(e,"relative");if(0===t.length)throw new r("Relative path is required");return t.join("/")}(t);return"/"===i?`/${o}`:`${i}/${o}`},"sanitizeMetadata",0,function(e){let t={};for(let r of["type","filename","name","path","description","author","year","coverUrl","category","tags","isBroken","uploadId","originalFilename","originalSize","mimeType","chunkIndex","totalChunks"])r in e&&(t[r]="tags"===r?function(e){let t=Array.isArray(e)?e:"string"==typeof e?e.split(","):[],r=new Set,a=[];for(let e of t){if("string"!=typeof e)continue;let t=e.trim().replace(/\s+/g," ");if(!t)continue;let n=t.toLowerCase();r.has(n)||(r.add(n),a.push(t))}return a}(e[r]):e[r]);return t},"validateFileSize",0,function(e){if(e<0)throw new r("File size cannot be negative");if(e>0x80000000)throw new r("File size exceeds maximum of 2GB")},"validateFilename",0,i,"validateFolderName",0,function(e){if(!e||0===e.trim().length)throw new r("Folder name is required");let t=e.trim();if(t.length>255)throw new r("Folder name exceeds maximum length of 255");if(/[<>:"|?*\x00-\x1f/\\]/.test(t))throw new r("Folder name contains invalid characters");if("."===t||".."===t)throw new r("Invalid folder name");return t},"validateMetadata",0,function(e){if(void 0!==e.filename&&i(e.filename),void 0!==e.description&&"string"==typeof e.description&&e.description.length>5e3)throw new r("Description exceeds maximum length of 5000");if(void 0!==e.author&&"string"==typeof e.author&&e.author.length>500)throw new r("Author name exceeds maximum length of 500");if(void 0!==e.year&&""!==e.year){let t="string"==typeof e.year?parseInt(e.year,10):e.year;if(isNaN(t)||t<1900||t>2100)throw new r("Year must be between 1900 and 2100")}if(void 0!==e.coverUrl&&"string"==typeof e.coverUrl&&""!==e.coverUrl){if(e.coverUrl.length>2048)throw new r("Cover URL exceeds maximum length of 2048");try{new URL(e.coverUrl)}catch{throw new r("Invalid cover URL format")}}if(void 0!==e.tags){let t=Array.isArray(e.tags)?e.tags:"string"==typeof e.tags?e.tags.split(","):[];if(t.length>50)throw new r("Too many tags; maximum is 50");for(let e of t){if("string"!=typeof e)throw new r("Tags must be strings");if(e.trim().length>64)throw new r("Tag exceeds maximum length of 64")}}if(void 0!==e.isBroken&&"boolean"!=typeof e.isBroken)throw new r("Broken flag must be boolean")},"validatePath",0,n,"validateSearchQuery",0,function(e){if(!e)return"";if(e.length>500)throw new r("Search query too long");return e.trim()}])},6126,e=>{"use strict";var t=e.i(54799),r=e.i(41750);function a(e,a,n,i,o){let s=(0,r.getStateDb)(),u=Date.now(),l={token:t.default.randomBytes(24).toString("hex"),targetType:e,folderPath:a,groupId:n,expiresAt:u+i,createdAt:u};return"number"==typeof o&&(l.fileId=o),s.transaction(e=>{s.prepare("DELETE FROM share_tokens WHERE expires_at <= ? OR revoked_at IS NOT NULL").run(Date.now()),s.prepare(`
      INSERT INTO share_tokens (token, target_type, folder_path, file_id, group_id, expires_at, created_at, revoked_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
    `).run(e.token,e.targetType,e.folderPath,e.fileId??null,e.groupId,e.expiresAt,e.createdAt)})(l),l}e.s(["createFileShareToken",0,function(e,t,r,n){return a("file",e,r,n,t)},"createShareToken",0,function(e,t,r){return a("folder",e,t,r)},"validateShareToken",0,function(e){let t,a=(0,r.getStateDb)().prepare(`
    SELECT token, target_type, folder_path, file_id, group_id, expires_at, created_at
    FROM share_tokens
    WHERE token = ? AND revoked_at IS NULL AND expires_at > ?
  `).get(e,Date.now());return a?(t={token:a.token,targetType:"file"===a.target_type?"file":"folder",folderPath:a.folder_path,groupId:a.group_id,expiresAt:a.expires_at,createdAt:a.created_at},"number"==typeof a.file_id&&(t.fileId=a.file_id),t):null}])},61727,e=>{"use strict";var t=e.i(47909),r=e.i(74017),a=e.i(96250),n=e.i(59756),i=e.i(61916),o=e.i(74677),s=e.i(69741),u=e.i(16795),l=e.i(87718),d=e.i(95169),p=e.i(47587),c=e.i(66012),E=e.i(70101),T=e.i(26937),f=e.i(10372),h=e.i(93695);e.i(52474);var N=e.i(220),_=e.i(89171),g=e.i(6126),R=e.i(85140),m=e.i(53452);let L={"1h":36e5,"1d":864e5,"2d":1728e5,"7d":6048e5,"30d":2592e6};async function A(e){try{let{folderPath:t,groupId:r,ttl:a}=await e.json();if(!t||"string"!=typeof t)return _.NextResponse.json({error:"Missing folderPath"},{status:400});let n=L[a]??864e5,i=r||(0,R.getActiveGroupId)();if(!i)return _.NextResponse.json({error:"Missing groupId"},{status:500});let o=(0,m.validatePath)(t),s=(0,g.createShareToken)(o,i,n);return _.NextResponse.json({token:s.token,expiresAt:s.expiresAt})}catch(t){if(t instanceof m.ValidationError)return _.NextResponse.json({error:t.message},{status:400});let e=t instanceof Error?t.message:"Unknown error";return _.NextResponse.json({error:e},{status:500})}}e.s(["POST",0,A],32088);var I=e.i(32088);let x=new t.AppRouteRouteModule({definition:{kind:r.RouteKind.APP_ROUTE,page:"/api/share/folder/route",pathname:"/api/share/folder",filename:"route",bundlePath:""},distDir:".next",relativeProjectDir:"",resolvedPagePath:"[project]/src/app/api/share/folder/route.ts",nextConfigOutput:"standalone",userland:I,...{}}),{workAsyncStorage:O,workUnitAsyncStorage:w,serverHooks:v}=x;async function S(e,t,a){a.requestMeta&&(0,n.setRequestMeta)(e,a.requestMeta),x.isDev&&(0,n.addRequestMeta)(e,"devRequestTimingInternalsEnd",process.hrtime.bigint());let _="/api/share/folder/route";_=_.replace(/\/index$/,"")||"/";let g=await x.prepare(e,t,{srcPage:_,multiZoneDraftMode:!1});if(!g)return t.statusCode=400,t.end("Bad Request"),null==a.waitUntil||a.waitUntil.call(a,Promise.resolve()),null;let{buildId:R,params:m,nextConfig:L,parsedUrl:A,isDraftMode:I,prerenderManifest:O,routerServerContext:w,isOnDemandRevalidate:v,revalidateOnlyGenerated:S,resolvedPathname:U,clientReferenceManifest:y,serverActionsManifest:k}=g,C=(0,s.normalizeAppPath)(_),b=!!(O.dynamicRoutes[C]||O.routes[U]),F=async()=>((null==w?void 0:w.render404)?await w.render404(e,t,A,!1):t.end("This page could not be found"),null);if(b&&!I){let e=!!O.routes[U],t=O.dynamicRoutes[C];if(t&&!1===t.fallback&&!e){if(L.adapterPath)return await F();throw new h.NoFallbackError}}let D=null;!b||x.isDev||I||(D="/index"===(D=U)?"/":D);let P=!0===x.isDev||!b,X=b&&!P;k&&y&&(0,o.setManifestsSingleton)({page:_,clientReferenceManifest:y,serverActionsManifest:k});let q=e.method||"GET",j=(0,i.getTracer)(),G=j.getActiveScopeSpan(),M=!!(null==w?void 0:w.isWrappedByNextServer),H=!!(0,n.getRequestMeta)(e,"minimalMode"),B=(0,n.getRequestMeta)(e,"incrementalCache")||await x.getIncrementalCache(e,L,O,H);null==B||B.resetRequestCache(),globalThis.__incrementalCache=B;let Y={params:m,previewProps:O.preview,renderOpts:{experimental:{authInterrupts:!!L.experimental.authInterrupts},cacheComponents:!!L.cacheComponents,supportsDynamicResponse:P,incrementalCache:B,cacheLifeProfiles:L.cacheLife,waitUntil:a.waitUntil,onClose:e=>{t.on("close",e)},onAfterTaskError:void 0,onInstrumentationRequestError:(t,r,a,n)=>x.onRequestError(e,t,a,n,w)},sharedContext:{buildId:R}},K=new u.NodeNextRequest(e),z=new u.NodeNextResponse(t),$=l.NextRequestAdapter.fromNodeNextRequest(K,(0,l.signalFromNodeResponse)(t));try{let n,o=async e=>x.handle($,Y).finally(()=>{if(!e)return;e.setAttributes({"http.status_code":t.statusCode,"next.rsc":!1});let r=j.getRootSpanAttributes();if(!r)return;if(r.get("next.span_type")!==d.BaseServerSpan.handleRequest)return void console.warn(`Unexpected root span type '${r.get("next.span_type")}'. Please report this Next.js issue https://github.com/vercel/next.js`);let a=r.get("next.route");if(a){let t=`${q} ${a}`;e.setAttributes({"next.route":a,"http.route":a,"next.span_name":t}),e.updateName(t),n&&n!==e&&(n.setAttribute("http.route",a),n.updateName(t))}else e.updateName(`${q} ${_}`)}),s=async n=>{var i,s;let u=async({previousCacheEntry:r})=>{try{if(!H&&v&&S&&!r)return t.statusCode=404,t.setHeader("x-nextjs-cache","REVALIDATED"),t.end("This page could not be found"),null;let i=await o(n);e.fetchMetrics=Y.renderOpts.fetchMetrics;let s=Y.renderOpts.pendingWaitUntil;s&&a.waitUntil&&(a.waitUntil(s),s=void 0);let u=Y.renderOpts.collectedTags;if(!b)return await (0,c.sendResponse)(K,z,i,Y.renderOpts.pendingWaitUntil),null;{let e=await i.blob(),t=(0,E.toNodeOutgoingHttpHeaders)(i.headers);u&&(t[f.NEXT_CACHE_TAGS_HEADER]=u),!t["content-type"]&&e.type&&(t["content-type"]=e.type);let r=void 0!==Y.renderOpts.collectedRevalidate&&!(Y.renderOpts.collectedRevalidate>=f.INFINITE_CACHE)&&Y.renderOpts.collectedRevalidate,a=void 0===Y.renderOpts.collectedExpire||Y.renderOpts.collectedExpire>=f.INFINITE_CACHE?void 0:Y.renderOpts.collectedExpire;return{value:{kind:N.CachedRouteKind.APP_ROUTE,status:i.status,body:Buffer.from(await e.arrayBuffer()),headers:t},cacheControl:{revalidate:r,expire:a}}}}catch(t){throw(null==r?void 0:r.isStale)&&await x.onRequestError(e,t,{routerKind:"App Router",routePath:_,routeType:"route",revalidateReason:(0,p.getRevalidateReason)({isStaticGeneration:X,isOnDemandRevalidate:v})},!1,w),t}},l=await x.handleResponse({req:e,nextConfig:L,cacheKey:D,routeKind:r.RouteKind.APP_ROUTE,isFallback:!1,prerenderManifest:O,isRoutePPREnabled:!1,isOnDemandRevalidate:v,revalidateOnlyGenerated:S,responseGenerator:u,waitUntil:a.waitUntil,isMinimalMode:H});if(!b)return null;if((null==l||null==(i=l.value)?void 0:i.kind)!==N.CachedRouteKind.APP_ROUTE)throw Object.defineProperty(Error(`Invariant: app-route received invalid cache entry ${null==l||null==(s=l.value)?void 0:s.kind}`),"__NEXT_ERROR_CODE",{value:"E701",enumerable:!1,configurable:!0});H||t.setHeader("x-nextjs-cache",v?"REVALIDATED":l.isMiss?"MISS":l.isStale?"STALE":"HIT"),I&&t.setHeader("Cache-Control","private, no-cache, no-store, max-age=0, must-revalidate");let d=(0,E.fromNodeOutgoingHttpHeaders)(l.value.headers);return H&&b||d.delete(f.NEXT_CACHE_TAGS_HEADER),!l.cacheControl||t.getHeader("Cache-Control")||d.get("Cache-Control")||d.set("Cache-Control",(0,T.getCacheControlHeader)(l.cacheControl)),await (0,c.sendResponse)(K,z,new Response(l.value.body,{headers:d,status:l.value.status||200})),null};M&&G?await s(G):(n=j.getActiveScopeSpan(),await j.withPropagatedContext(e.headers,()=>j.trace(d.BaseServerSpan.handleRequest,{spanName:`${q} ${_}`,kind:i.SpanKind.SERVER,attributes:{"http.method":q,"http.target":e.url}},s),void 0,!M))}catch(t){if(t instanceof h.NoFallbackError||await x.onRequestError(e,t,{routerKind:"App Router",routePath:C,routeType:"route",revalidateReason:(0,p.getRevalidateReason)({isStaticGeneration:X,isOnDemandRevalidate:v})},!1,w),b)throw t;return await (0,c.sendResponse)(K,z,new Response(null,{status:500})),null}}e.s(["handler",0,S,"patchFetch",0,function(){return(0,a.patchFetch)({workAsyncStorage:O,workUnitAsyncStorage:w})},"routeModule",0,x,"serverHooks",0,v,"workAsyncStorage",0,O,"workUnitAsyncStorage",0,w],61727)}];

//# sourceMappingURL=%5Broot-of-the-server%5D__0banmy8._.js.map