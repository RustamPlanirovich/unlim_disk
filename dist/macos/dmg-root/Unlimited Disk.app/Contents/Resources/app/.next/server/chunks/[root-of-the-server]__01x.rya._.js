module.exports=[50377,e=>{"use strict";var t=e.i(22734),r=e.i(14747);let a=r.default.join(process.cwd(),"data"),n=r.default.join(a,"app.log");function s(e,r,s,i){var o={ts:new Date().toISOString(),level:e,module:r,message:s,...i?{meta:i}:{}};try{t.default.existsSync(a)||t.default.mkdirSync(a,{recursive:!0});try{t.default.existsSync(n)&&t.default.statSync(n).size>=0xa00000&&t.default.renameSync(n,n+".1")}catch{}t.default.appendFileSync(n,JSON.stringify(o)+"\n","utf-8")}catch{}}e.s(["createLogger",0,function(e){return{debug:(t,r)=>s("debug",e,t,r),info:(t,r)=>s("info",e,t,r),warn:(t,r)=>s("warn",e,t,r),error:(t,r)=>s("error",e,t,r)}}])},93695,(e,t,r)=>{t.exports=e.x("next/dist/shared/lib/no-fallback-error.external.js",()=>require("next/dist/shared/lib/no-fallback-error.external.js"))},22734,(e,t,r)=>{t.exports=e.x("fs",()=>require("fs"))},85148,(e,t,r)=>{t.exports=e.x("better-sqlite3-90e2652d1716b047",()=>require("better-sqlite3-90e2652d1716b047"))},41750,e=>{"use strict";var t=e.i(22734),r=e.i(14747),a=e.i(85148);let n=r.default.join(process.cwd(),"data"),s=r.default.join(n,"app-state.db"),i=r.default.join(n,"settings.json"),o=r.default.join(n,"groups.json"),u=r.default.join(n,"share-tokens.json"),d=r.default.join(n,"chunk-sessions.json"),l=r.default.join(n,"upload-queue.json"),p="settings-json-import-v1",E="groups-json-import-v1",T="share-tokens-json-import-v1",c="chunk-sessions-json-import-v1",N="upload-queue-json-import-v1",_="upload-queue-startup-recovery-v1",R=null;function L(e){try{if(!t.default.existsSync(e))return null;return JSON.parse(t.default.readFileSync(e,"utf-8"))}catch{return null}}function f(e,t,r,a){e.prepare(`PRAGMA table_info(${t})`).all().some(e=>e.name===r)||e.exec(`ALTER TABLE ${t} ADD COLUMN ${r} ${a}`)}function g(e,t){return!!e.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get(t)}function h(e,t){e.prepare(`
    INSERT OR REPLACE INTO schema_migrations (name, applied_at)
    VALUES (?, ?)
  `).run(t,Date.now())}e.s(["getStateDb",0,function(){var e,r;return R?R:(t.default.existsSync(n)||t.default.mkdirSync(n,{recursive:!0}),(R=new a.default(s)).pragma("journal_mode = WAL"),R.pragma("foreign_keys = ON"),R.pragma("busy_timeout = 5000"),(e=R).exec(`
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
  `),f(e,"share_tokens","target_type","TEXT NOT NULL DEFAULT 'folder'"),f(e,"share_tokens","file_id","INTEGER"),f(e,"chunk_sessions","chunk_size","INTEGER"),!function(e){if(g(e,p))return;if(e.prepare("SELECT COUNT(*) AS count FROM app_settings").get().count>0)return h(e,p);let t=L(i);if(!t)return;let r=["botToken","notifyChatId","botReceiverEnabled"],a=e.prepare(`
    INSERT OR REPLACE INTO app_settings (key, value_json, updated_at)
    VALUES (?, ?, ?)
  `),n=Date.now();e.transaction(()=>{for(let e of r){let r=t[e];void 0!==r&&a.run(e,JSON.stringify(r),n)}h(e,p)})()}(r=R),function(e){if(g(e,E))return;if(e.prepare("SELECT COUNT(*) AS count FROM groups").get().count>0)return h(e,E);let t=L(o);if(!t?.groups?.length)return;let r=e.prepare(`
    INSERT OR REPLACE INTO groups (id, name, role, created_at, updated_at)
    VALUES (@id, @name, @role, @createdAt, @updatedAt)
  `),a=Date.now();e.transaction(()=>{for(let e of t.groups)r.run({id:e.id,name:e.name,role:e.role,createdAt:a,updatedAt:a});h(e,E)})()}(r),function(e){if(g(e,T))return;if(e.prepare("SELECT COUNT(*) AS count FROM share_tokens").get().count>0)return h(e,T);let t=L(u);if(!t?.length)return;let r=e.prepare(`
    INSERT OR REPLACE INTO share_tokens (token, target_type, folder_path, file_id, group_id, expires_at, created_at, revoked_at)
    VALUES (@token, @targetType, @folderPath, @fileId, @groupId, @expiresAt, @createdAt, NULL)
  `);e.transaction(()=>{for(let e of t)r.run({...e,targetType:e.targetType??"folder",fileId:e.fileId??null});h(e,T)})()}(r),function(e){if(g(e,c))return;let t=e.prepare("SELECT COUNT(*) AS count FROM chunk_sessions").get(),r=e.prepare("SELECT COUNT(*) AS count FROM chunk_session_messages").get();if(t.count>0||r.count>0)return h(e,c);let a=L(d);if(!a||0===Object.keys(a).length)return;let n=e.prepare(`
    INSERT OR REPLACE INTO chunk_sessions (
      upload_id, filename, path, mime_type, original_size, total_chunks, chunk_size, status, created_at, updated_at
    ) VALUES (
      @uploadId, @filename, @path, @mimeType, @originalSize, @totalChunks, @chunkSize, @status, @createdAt, @updatedAt
    )
  `),s=e.prepare(`
    INSERT OR REPLACE INTO chunk_session_messages (upload_id, chunk_index, message_id)
    VALUES (?, ?, ?)
  `);e.transaction(()=>{for(let e of Object.values(a))for(let[t,r]of(n.run({...e,chunkSize:e.chunkSize??null}),Object.entries(e.chunkMessageIds)))s.run(e.uploadId,Number(t),r);h(e,c)})()}(r),function(e){if(g(e,N))return;if(e.prepare("SELECT COUNT(*) AS count FROM upload_queue").get().count>0)return h(e,N);let t=L(l);if(!t?.length)return;let r=e.prepare(`
    INSERT OR REPLACE INTO upload_queue (
      id, filename, path, size, mime_type, priority, status, retry_count, error_message,
      chunk_index, total_chunks, upload_id, batch_id, created_at, started_at, completed_at, updated_at
    ) VALUES (
      @id, @filename, @path, @size, @mimeType, @priority, @status, @retryCount, @errorMessage,
      @chunkIndex, @totalChunks, @uploadId, @batchId, @createdAt, @startedAt, @completedAt, @updatedAt
    )
  `);e.transaction(()=>{for(let e of t)r.run({...e,updatedAt:e.completedAt??e.startedAt??e.createdAt});h(e,N)})()}(r),g(r,_)||r.transaction(()=>{r.prepare(`
      UPDATE upload_queue
      SET status = 'pending', updated_at = ?, started_at = NULL
      WHERE status IN ('processing', 'deferred')
    `).run(Date.now()),h(r,_)})(),R)}])},85140,e=>{"use strict";var t=e.i(41750);function r(){let e=(0,t.getStateDb)().prepare(`
    SELECT id, name, role
    FROM groups
    ORDER BY CASE WHEN role = 'active' THEN 0 ELSE 1 END, name ASC, id ASC
  `).all();if(0===e.length){let e;return{groups:(e=process.env.TELEGRAM_GROUP_ID)?[{id:e,name:"Default",role:"active"}]:[]}}return{groups:e}}e.s(["getActiveGroupId",0,function(){let{groups:e}=r(),t=e.find(e=>"active"===e.role);if(!t)throw Error("No active group configured");return t.id},"loadGroups",0,r,"saveGroups",0,function(e){let r=(0,t.getStateDb)(),a=r.prepare("DELETE FROM groups"),n=r.prepare(`
    INSERT INTO groups (id, name, role, created_at, updated_at)
    VALUES (@id, @name, @role, @createdAt, @updatedAt)
  `);r.transaction(e=>{a.run();let t=Date.now();for(let r of e.groups)n.run({id:r.id,name:r.name,role:r.role,createdAt:t,updatedAt:t})})(e)}])},18622,(e,t,r)=>{t.exports=e.x("next/dist/compiled/next-server/app-page-turbo.runtime.prod.js",()=>require("next/dist/compiled/next-server/app-page-turbo.runtime.prod.js"))},32319,(e,t,r)=>{t.exports=e.x("next/dist/server/app-render/work-unit-async-storage.external.js",()=>require("next/dist/server/app-render/work-unit-async-storage.external.js"))},56704,(e,t,r)=>{t.exports=e.x("next/dist/server/app-render/work-async-storage.external.js",()=>require("next/dist/server/app-render/work-async-storage.external.js"))},24725,(e,t,r)=>{t.exports=e.x("next/dist/server/app-render/after-task-async-storage.external.js",()=>require("next/dist/server/app-render/after-task-async-storage.external.js"))},14747,(e,t,r)=>{t.exports=e.x("path",()=>require("path"))},70406,(e,t,r)=>{t.exports=e.x("next/dist/compiled/@opentelemetry/api",()=>require("next/dist/compiled/@opentelemetry/api"))},24361,(e,t,r)=>{t.exports=e.x("util",()=>require("util"))},54799,(e,t,r)=>{t.exports=e.x("crypto",()=>require("crypto"))},38068,e=>{"use strict";e.i(47499);var t=e.i(93993),r=e.i(706);let a=Number(process.env.TELEGRAM_API_ID),n=process.env.TELEGRAM_API_HASH,s=process.env.TELEGRAM_SESSION,i=null,o=null,u=async()=>i?(i.connected||await i.connect(),i):o||(o=(async()=>{if(!a||!n)throw Error("Missing Telegram API credentials. Please check .env.local");if(!s)throw Error("Missing TELEGRAM_SESSION. Please run `node src/scripts/login.js` to authenticate with your phone number and generate a session string.");let e=new r.StringSession(s),o=new t.TelegramClient(e,a,n,{connectionRetries:5});if(await o.connect(),!await o.checkAuthorization())throw Error("The session string is invalid or expired. Please re-run the login script.");return await o.getDialogs({limit:500}),i=o,o})());e.s(["getTelegramClient",0,u])},47982,e=>{"use strict";var t=e.i(47909),r=e.i(74017),a=e.i(96250),n=e.i(59756),s=e.i(61916),i=e.i(74677),o=e.i(69741),u=e.i(16795),d=e.i(87718),l=e.i(95169),p=e.i(47587),E=e.i(66012),T=e.i(70101),c=e.i(26937),N=e.i(10372),_=e.i(93695);e.i(52474);var R=e.i(220),L=e.i(89171),f=e.i(38068),g=e.i(85140),h=e.i(50377),A=e.i(874);let I=(0,h.createLogger)("ReadTextAPI");async function O(e){try{let{searchParams:t}=new URL(e.url),r=t.get("id"),a=t.get("groupId")||(0,g.getActiveGroupId)();if(!r||!a)return L.NextResponse.json({error:"Missing params"},{status:400});let n=Number(r);if(!Number.isInteger(n))return L.NextResponse.json({error:"Invalid id"},{status:400});let s=await (0,f.getTelegramClient)(),i=await s.getMessages(a,{ids:[n]});if(0===i.length||!i[0]||!i[0].media)return L.NextResponse.json({error:"Not found"},{status:404});let o=i[0].media,u=A.Buffer.alloc(0);for await(let e of s.iterDownload({file:o,requestSize:1048576}))u=A.Buffer.concat([u,e]);let d=u.toString("utf-8");return new L.NextResponse(d,{headers:{"Content-Type":"text/plain; charset=utf-8","Cache-Control":"no-store, max-age=0"}})}catch(t){I.error("Error reading text file",{message:t instanceof Error?t.message:String(t)});let e=t instanceof Error?t.message:"Unknown error";return L.NextResponse.json({error:e},{status:500})}}e.s(["GET",0,O,"dynamic",0,"force-dynamic"],78678);var m=e.i(78678);let S=new t.AppRouteRouteModule({definition:{kind:r.RouteKind.APP_ROUTE,page:"/api/read-text/route",pathname:"/api/read-text",filename:"route",bundlePath:""},distDir:".next",relativeProjectDir:"",resolvedPagePath:"[project]/src/app/api/read-text/route.ts",nextConfigOutput:"standalone",userland:m,...{}}),{workAsyncStorage:x,workUnitAsyncStorage:U,serverHooks:v}=S;async function C(e,t,a){a.requestMeta&&(0,n.setRequestMeta)(e,a.requestMeta),S.isDev&&(0,n.addRequestMeta)(e,"devRequestTimingInternalsEnd",process.hrtime.bigint());let L="/api/read-text/route";L=L.replace(/\/index$/,"")||"/";let f=await S.prepare(e,t,{srcPage:L,multiZoneDraftMode:!1});if(!f)return t.statusCode=400,t.end("Bad Request"),null==a.waitUntil||a.waitUntil.call(a,Promise.resolve()),null;let{buildId:g,params:h,nextConfig:A,parsedUrl:I,isDraftMode:O,prerenderManifest:m,routerServerContext:x,isOnDemandRevalidate:U,revalidateOnlyGenerated:v,resolvedPathname:C,clientReferenceManifest:y,serverActionsManifest:k}=f,w=(0,o.normalizeAppPath)(L),b=!!(m.dynamicRoutes[w]||m.routes[C]),X=async()=>((null==x?void 0:x.render404)?await x.render404(e,t,I,!1):t.end("This page could not be found"),null);if(b&&!O){let e=!!m.routes[C],t=m.dynamicRoutes[w];if(t&&!1===t.fallback&&!e){if(A.adapterPath)return await X();throw new _.NoFallbackError}}let D=null;!b||S.isDev||O||(D="/index"===(D=C)?"/":D);let G=!0===S.isDev||!b,P=b&&!G;k&&y&&(0,i.setManifestsSingleton)({page:L,clientReferenceManifest:y,serverActionsManifest:k});let F=e.method||"GET",q=(0,s.getTracer)(),j=q.getActiveScopeSpan(),M=!!(null==x?void 0:x.isWrappedByNextServer),H=!!(0,n.getRequestMeta)(e,"minimalMode"),Y=(0,n.getRequestMeta)(e,"incrementalCache")||await S.getIncrementalCache(e,A,m,H);null==Y||Y.resetRequestCache(),globalThis.__incrementalCache=Y;let B={params:h,previewProps:m.preview,renderOpts:{experimental:{authInterrupts:!!A.experimental.authInterrupts},cacheComponents:!!A.cacheComponents,supportsDynamicResponse:G,incrementalCache:Y,cacheLifeProfiles:A.cacheLife,waitUntil:a.waitUntil,onClose:e=>{t.on("close",e)},onAfterTaskError:void 0,onInstrumentationRequestError:(t,r,a,n)=>S.onRequestError(e,t,a,n,x)},sharedContext:{buildId:g}},K=new u.NodeNextRequest(e),z=new u.NodeNextResponse(t),$=d.NextRequestAdapter.fromNodeNextRequest(K,(0,d.signalFromNodeResponse)(t));try{let n,i=async e=>S.handle($,B).finally(()=>{if(!e)return;e.setAttributes({"http.status_code":t.statusCode,"next.rsc":!1});let r=q.getRootSpanAttributes();if(!r)return;if(r.get("next.span_type")!==l.BaseServerSpan.handleRequest)return void console.warn(`Unexpected root span type '${r.get("next.span_type")}'. Please report this Next.js issue https://github.com/vercel/next.js`);let a=r.get("next.route");if(a){let t=`${F} ${a}`;e.setAttributes({"next.route":a,"http.route":a,"next.span_name":t}),e.updateName(t),n&&n!==e&&(n.setAttribute("http.route",a),n.updateName(t))}else e.updateName(`${F} ${L}`)}),o=async n=>{var s,o;let u=async({previousCacheEntry:r})=>{try{if(!H&&U&&v&&!r)return t.statusCode=404,t.setHeader("x-nextjs-cache","REVALIDATED"),t.end("This page could not be found"),null;let s=await i(n);e.fetchMetrics=B.renderOpts.fetchMetrics;let o=B.renderOpts.pendingWaitUntil;o&&a.waitUntil&&(a.waitUntil(o),o=void 0);let u=B.renderOpts.collectedTags;if(!b)return await (0,E.sendResponse)(K,z,s,B.renderOpts.pendingWaitUntil),null;{let e=await s.blob(),t=(0,T.toNodeOutgoingHttpHeaders)(s.headers);u&&(t[N.NEXT_CACHE_TAGS_HEADER]=u),!t["content-type"]&&e.type&&(t["content-type"]=e.type);let r=void 0!==B.renderOpts.collectedRevalidate&&!(B.renderOpts.collectedRevalidate>=N.INFINITE_CACHE)&&B.renderOpts.collectedRevalidate,a=void 0===B.renderOpts.collectedExpire||B.renderOpts.collectedExpire>=N.INFINITE_CACHE?void 0:B.renderOpts.collectedExpire;return{value:{kind:R.CachedRouteKind.APP_ROUTE,status:s.status,body:Buffer.from(await e.arrayBuffer()),headers:t},cacheControl:{revalidate:r,expire:a}}}}catch(t){throw(null==r?void 0:r.isStale)&&await S.onRequestError(e,t,{routerKind:"App Router",routePath:L,routeType:"route",revalidateReason:(0,p.getRevalidateReason)({isStaticGeneration:P,isOnDemandRevalidate:U})},!1,x),t}},d=await S.handleResponse({req:e,nextConfig:A,cacheKey:D,routeKind:r.RouteKind.APP_ROUTE,isFallback:!1,prerenderManifest:m,isRoutePPREnabled:!1,isOnDemandRevalidate:U,revalidateOnlyGenerated:v,responseGenerator:u,waitUntil:a.waitUntil,isMinimalMode:H});if(!b)return null;if((null==d||null==(s=d.value)?void 0:s.kind)!==R.CachedRouteKind.APP_ROUTE)throw Object.defineProperty(Error(`Invariant: app-route received invalid cache entry ${null==d||null==(o=d.value)?void 0:o.kind}`),"__NEXT_ERROR_CODE",{value:"E701",enumerable:!1,configurable:!0});H||t.setHeader("x-nextjs-cache",U?"REVALIDATED":d.isMiss?"MISS":d.isStale?"STALE":"HIT"),O&&t.setHeader("Cache-Control","private, no-cache, no-store, max-age=0, must-revalidate");let l=(0,T.fromNodeOutgoingHttpHeaders)(d.value.headers);return H&&b||l.delete(N.NEXT_CACHE_TAGS_HEADER),!d.cacheControl||t.getHeader("Cache-Control")||l.get("Cache-Control")||l.set("Cache-Control",(0,c.getCacheControlHeader)(d.cacheControl)),await (0,E.sendResponse)(K,z,new Response(d.value.body,{headers:l,status:d.value.status||200})),null};M&&j?await o(j):(n=q.getActiveScopeSpan(),await q.withPropagatedContext(e.headers,()=>q.trace(l.BaseServerSpan.handleRequest,{spanName:`${F} ${L}`,kind:s.SpanKind.SERVER,attributes:{"http.method":F,"http.target":e.url}},o),void 0,!M))}catch(t){if(t instanceof _.NoFallbackError||await S.onRequestError(e,t,{routerKind:"App Router",routePath:w,routeType:"route",revalidateReason:(0,p.getRevalidateReason)({isStaticGeneration:P,isOnDemandRevalidate:U})},!1,x),b)throw t;return await (0,E.sendResponse)(K,z,new Response(null,{status:500})),null}}e.s(["handler",0,C,"patchFetch",0,function(){return(0,a.patchFetch)({workAsyncStorage:x,workUnitAsyncStorage:U})},"routeModule",0,S,"serverHooks",0,v,"workAsyncStorage",0,x,"workUnitAsyncStorage",0,U],47982)}];

//# sourceMappingURL=%5Broot-of-the-server%5D__01x.rya._.js.map