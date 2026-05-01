module.exports=[18622,(e,t,a)=>{t.exports=e.x("next/dist/compiled/next-server/app-page-turbo.runtime.prod.js",()=>require("next/dist/compiled/next-server/app-page-turbo.runtime.prod.js"))},32319,(e,t,a)=>{t.exports=e.x("next/dist/server/app-render/work-unit-async-storage.external.js",()=>require("next/dist/server/app-render/work-unit-async-storage.external.js"))},56704,(e,t,a)=>{t.exports=e.x("next/dist/server/app-render/work-async-storage.external.js",()=>require("next/dist/server/app-render/work-async-storage.external.js"))},24725,(e,t,a)=>{t.exports=e.x("next/dist/server/app-render/after-task-async-storage.external.js",()=>require("next/dist/server/app-render/after-task-async-storage.external.js"))},14747,(e,t,a)=>{t.exports=e.x("path",()=>require("path"))},70406,(e,t,a)=>{t.exports=e.x("next/dist/compiled/@opentelemetry/api",()=>require("next/dist/compiled/@opentelemetry/api"))},93695,(e,t,a)=>{t.exports=e.x("next/dist/shared/lib/no-fallback-error.external.js",()=>require("next/dist/shared/lib/no-fallback-error.external.js"))},22734,(e,t,a)=>{t.exports=e.x("fs",()=>require("fs"))},85148,(e,t,a)=>{t.exports=e.x("better-sqlite3-90e2652d1716b047",()=>require("better-sqlite3-90e2652d1716b047"))},41750,e=>{"use strict";var t=e.i(22734),a=e.i(14747),r=e.i(85148);let n=a.default.join(process.cwd(),"data"),o=a.default.join(n,"app-state.db"),s=a.default.join(n,"settings.json"),i=a.default.join(n,"groups.json"),u=a.default.join(n,"share-tokens.json"),d=a.default.join(n,"chunk-sessions.json"),l=a.default.join(n,"upload-queue.json"),E="settings-json-import-v1",p="groups-json-import-v1",T="share-tokens-json-import-v1",c="chunk-sessions-json-import-v1",N="upload-queue-json-import-v1",_="upload-queue-startup-recovery-v1",R=null;function L(e){try{if(!t.default.existsSync(e))return null;return JSON.parse(t.default.readFileSync(e,"utf-8"))}catch{return null}}function f(e,t,a,r){e.prepare(`PRAGMA table_info(${t})`).all().some(e=>e.name===a)||e.exec(`ALTER TABLE ${t} ADD COLUMN ${a} ${r}`)}function h(e,t){return!!e.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get(t)}function O(e,t){e.prepare(`
    INSERT OR REPLACE INTO schema_migrations (name, applied_at)
    VALUES (?, ?)
  `).run(t,Date.now())}e.s(["getStateDb",0,function(){var e,a;return R?R:(t.default.existsSync(n)||t.default.mkdirSync(n,{recursive:!0}),(R=new r.default(o)).pragma("journal_mode = WAL"),R.pragma("foreign_keys = ON"),R.pragma("busy_timeout = 5000"),(e=R).exec(`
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
  `),f(e,"share_tokens","target_type","TEXT NOT NULL DEFAULT 'folder'"),f(e,"share_tokens","file_id","INTEGER"),f(e,"chunk_sessions","chunk_size","INTEGER"),!function(e){if(h(e,E))return;if(e.prepare("SELECT COUNT(*) AS count FROM app_settings").get().count>0)return O(e,E);let t=L(s);if(!t)return;let a=["botToken","notifyChatId","botReceiverEnabled"],r=e.prepare(`
    INSERT OR REPLACE INTO app_settings (key, value_json, updated_at)
    VALUES (?, ?, ?)
  `),n=Date.now();e.transaction(()=>{for(let e of a){let a=t[e];void 0!==a&&r.run(e,JSON.stringify(a),n)}O(e,E)})()}(a=R),function(e){if(h(e,p))return;if(e.prepare("SELECT COUNT(*) AS count FROM groups").get().count>0)return O(e,p);let t=L(i);if(!t?.groups?.length)return;let a=e.prepare(`
    INSERT OR REPLACE INTO groups (id, name, role, created_at, updated_at)
    VALUES (@id, @name, @role, @createdAt, @updatedAt)
  `),r=Date.now();e.transaction(()=>{for(let e of t.groups)a.run({id:e.id,name:e.name,role:e.role,createdAt:r,updatedAt:r});O(e,p)})()}(a),function(e){if(h(e,T))return;if(e.prepare("SELECT COUNT(*) AS count FROM share_tokens").get().count>0)return O(e,T);let t=L(u);if(!t?.length)return;let a=e.prepare(`
    INSERT OR REPLACE INTO share_tokens (token, target_type, folder_path, file_id, group_id, expires_at, created_at, revoked_at)
    VALUES (@token, @targetType, @folderPath, @fileId, @groupId, @expiresAt, @createdAt, NULL)
  `);e.transaction(()=>{for(let e of t)a.run({...e,targetType:e.targetType??"folder",fileId:e.fileId??null});O(e,T)})()}(a),function(e){if(h(e,c))return;let t=e.prepare("SELECT COUNT(*) AS count FROM chunk_sessions").get(),a=e.prepare("SELECT COUNT(*) AS count FROM chunk_session_messages").get();if(t.count>0||a.count>0)return O(e,c);let r=L(d);if(!r||0===Object.keys(r).length)return;let n=e.prepare(`
    INSERT OR REPLACE INTO chunk_sessions (
      upload_id, filename, path, mime_type, original_size, total_chunks, chunk_size, status, created_at, updated_at
    ) VALUES (
      @uploadId, @filename, @path, @mimeType, @originalSize, @totalChunks, @chunkSize, @status, @createdAt, @updatedAt
    )
  `),o=e.prepare(`
    INSERT OR REPLACE INTO chunk_session_messages (upload_id, chunk_index, message_id)
    VALUES (?, ?, ?)
  `);e.transaction(()=>{for(let e of Object.values(r))for(let[t,a]of(n.run({...e,chunkSize:e.chunkSize??null}),Object.entries(e.chunkMessageIds)))o.run(e.uploadId,Number(t),a);O(e,c)})()}(a),function(e){if(h(e,N))return;if(e.prepare("SELECT COUNT(*) AS count FROM upload_queue").get().count>0)return O(e,N);let t=L(l);if(!t?.length)return;let a=e.prepare(`
    INSERT OR REPLACE INTO upload_queue (
      id, filename, path, size, mime_type, priority, status, retry_count, error_message,
      chunk_index, total_chunks, upload_id, batch_id, created_at, started_at, completed_at, updated_at
    ) VALUES (
      @id, @filename, @path, @size, @mimeType, @priority, @status, @retryCount, @errorMessage,
      @chunkIndex, @totalChunks, @uploadId, @batchId, @createdAt, @startedAt, @completedAt, @updatedAt
    )
  `);e.transaction(()=>{for(let e of t)a.run({...e,updatedAt:e.completedAt??e.startedAt??e.createdAt});O(e,N)})()}(a),h(a,_)||a.transaction(()=>{a.prepare(`
      UPDATE upload_queue
      SET status = 'pending', updated_at = ?, started_at = NULL
      WHERE status IN ('processing', 'deferred')
    `).run(Date.now()),O(a,_)})(),R)}])},62086,e=>{"use strict";var t=e.i(41750);let a=["botToken","notifyChatId","botReceiverEnabled"];function r(){let e=(0,t.getStateDb)().prepare("SELECT key, value_json FROM app_settings").all(),a={};for(let t of e)a[t.key]=JSON.parse(t.value_json);return a}e.s(["getBotToken",0,function(){return r().botToken||process.env.TELEGRAM_BOT_TOKEN},"getNotifyChatId",0,function(){return r().notifyChatId||process.env.TELEGRAM_BOT_NOTIFY_CHAT_ID},"isBotReceiverEnabled",0,function(){let e=r();return"boolean"==typeof e.botReceiverEnabled?e.botReceiverEnabled:"false"!==process.env.TELEGRAM_BOT_RECEIVER},"readSettings",0,r,"writeSettings",0,function(e){let r=(0,t.getStateDb)(),n=r.prepare("DELETE FROM app_settings WHERE key = ?"),o=r.prepare(`
    INSERT OR REPLACE INTO app_settings (key, value_json, updated_at)
    VALUES (?, ?, ?)
  `);r.transaction(e=>{let t=Date.now();for(let r of a){let a=e[r];void 0===a?n.run(r):o.run(r,JSON.stringify(a),t)}})(e)}])},61525,e=>{"use strict";var t=e.i(47909),a=e.i(74017),r=e.i(96250),n=e.i(59756),o=e.i(61916),s=e.i(74677),i=e.i(69741),u=e.i(16795),d=e.i(87718),l=e.i(95169),E=e.i(47587),p=e.i(66012),T=e.i(70101),c=e.i(26937),N=e.i(10372),_=e.i(93695);e.i(52474);var R=e.i(220),L=e.i(89171),f=e.i(62086);async function h(){let e=(0,f.readSettings)();return L.NextResponse.json({botToken:e.botToken?"***":"",botTokenSet:!!e.botToken,notifyChatId:e.notifyChatId||"",botReceiverEnabled:e.botReceiverEnabled??!0})}async function O(e){let t=await e.json(),a={...(0,f.readSettings)()};return void 0!==t.notifyChatId&&(a.notifyChatId=t.notifyChatId),"boolean"==typeof t.botReceiverEnabled&&(a.botReceiverEnabled=t.botReceiverEnabled),t.botToken&&"***"!==t.botToken&&(a.botToken=t.botToken),(0,f.writeSettings)(a),L.NextResponse.json({ok:!0})}e.s(["GET",0,h,"POST",0,O],36189);var I=e.i(36189);let A=new t.AppRouteRouteModule({definition:{kind:a.RouteKind.APP_ROUTE,page:"/api/settings/route",pathname:"/api/settings",filename:"route",bundlePath:""},distDir:".next",relativeProjectDir:"",resolvedPagePath:"[project]/src/app/api/settings/route.ts",nextConfigOutput:"standalone",userland:I,...{}}),{workAsyncStorage:g,workUnitAsyncStorage:S,serverHooks:m}=A;async function U(e,t,r){r.requestMeta&&(0,n.setRequestMeta)(e,r.requestMeta),A.isDev&&(0,n.addRequestMeta)(e,"devRequestTimingInternalsEnd",process.hrtime.bigint());let L="/api/settings/route";L=L.replace(/\/index$/,"")||"/";let f=await A.prepare(e,t,{srcPage:L,multiZoneDraftMode:!1});if(!f)return t.statusCode=400,t.end("Bad Request"),null==r.waitUntil||r.waitUntil.call(r,Promise.resolve()),null;let{buildId:h,params:O,nextConfig:I,parsedUrl:g,isDraftMode:S,prerenderManifest:m,routerServerContext:U,isOnDemandRevalidate:x,revalidateOnlyGenerated:C,resolvedPathname:v,clientReferenceManifest:k,serverActionsManifest:y}=f,b=(0,i.normalizeAppPath)(L),X=!!(m.dynamicRoutes[b]||m.routes[v]),w=async()=>((null==U?void 0:U.render404)?await U.render404(e,t,g,!1):t.end("This page could not be found"),null);if(X&&!S){let e=!!m.routes[v],t=m.dynamicRoutes[b];if(t&&!1===t.fallback&&!e){if(I.adapterPath)return await w();throw new _.NoFallbackError}}let F=null;!X||A.isDev||S||(F="/index"===(F=v)?"/":F);let D=!0===A.isDev||!X,j=X&&!D;y&&k&&(0,s.setManifestsSingleton)({page:L,clientReferenceManifest:k,serverActionsManifest:y});let G=e.method||"GET",q=(0,o.getTracer)(),P=q.getActiveScopeSpan(),M=!!(null==U?void 0:U.isWrappedByNextServer),H=!!(0,n.getRequestMeta)(e,"minimalMode"),B=(0,n.getRequestMeta)(e,"incrementalCache")||await A.getIncrementalCache(e,I,m,H);null==B||B.resetRequestCache(),globalThis.__incrementalCache=B;let K={params:O,previewProps:m.preview,renderOpts:{experimental:{authInterrupts:!!I.experimental.authInterrupts},cacheComponents:!!I.cacheComponents,supportsDynamicResponse:D,incrementalCache:B,cacheLifeProfiles:I.cacheLife,waitUntil:r.waitUntil,onClose:e=>{t.on("close",e)},onAfterTaskError:void 0,onInstrumentationRequestError:(t,a,r,n)=>A.onRequestError(e,t,r,n,U)},sharedContext:{buildId:h}},Y=new u.NodeNextRequest(e),z=new u.NodeNextResponse(t),$=d.NextRequestAdapter.fromNodeNextRequest(Y,(0,d.signalFromNodeResponse)(t));try{let n,s=async e=>A.handle($,K).finally(()=>{if(!e)return;e.setAttributes({"http.status_code":t.statusCode,"next.rsc":!1});let a=q.getRootSpanAttributes();if(!a)return;if(a.get("next.span_type")!==l.BaseServerSpan.handleRequest)return void console.warn(`Unexpected root span type '${a.get("next.span_type")}'. Please report this Next.js issue https://github.com/vercel/next.js`);let r=a.get("next.route");if(r){let t=`${G} ${r}`;e.setAttributes({"next.route":r,"http.route":r,"next.span_name":t}),e.updateName(t),n&&n!==e&&(n.setAttribute("http.route",r),n.updateName(t))}else e.updateName(`${G} ${L}`)}),i=async n=>{var o,i;let u=async({previousCacheEntry:a})=>{try{if(!H&&x&&C&&!a)return t.statusCode=404,t.setHeader("x-nextjs-cache","REVALIDATED"),t.end("This page could not be found"),null;let o=await s(n);e.fetchMetrics=K.renderOpts.fetchMetrics;let i=K.renderOpts.pendingWaitUntil;i&&r.waitUntil&&(r.waitUntil(i),i=void 0);let u=K.renderOpts.collectedTags;if(!X)return await (0,p.sendResponse)(Y,z,o,K.renderOpts.pendingWaitUntil),null;{let e=await o.blob(),t=(0,T.toNodeOutgoingHttpHeaders)(o.headers);u&&(t[N.NEXT_CACHE_TAGS_HEADER]=u),!t["content-type"]&&e.type&&(t["content-type"]=e.type);let a=void 0!==K.renderOpts.collectedRevalidate&&!(K.renderOpts.collectedRevalidate>=N.INFINITE_CACHE)&&K.renderOpts.collectedRevalidate,r=void 0===K.renderOpts.collectedExpire||K.renderOpts.collectedExpire>=N.INFINITE_CACHE?void 0:K.renderOpts.collectedExpire;return{value:{kind:R.CachedRouteKind.APP_ROUTE,status:o.status,body:Buffer.from(await e.arrayBuffer()),headers:t},cacheControl:{revalidate:a,expire:r}}}}catch(t){throw(null==a?void 0:a.isStale)&&await A.onRequestError(e,t,{routerKind:"App Router",routePath:L,routeType:"route",revalidateReason:(0,E.getRevalidateReason)({isStaticGeneration:j,isOnDemandRevalidate:x})},!1,U),t}},d=await A.handleResponse({req:e,nextConfig:I,cacheKey:F,routeKind:a.RouteKind.APP_ROUTE,isFallback:!1,prerenderManifest:m,isRoutePPREnabled:!1,isOnDemandRevalidate:x,revalidateOnlyGenerated:C,responseGenerator:u,waitUntil:r.waitUntil,isMinimalMode:H});if(!X)return null;if((null==d||null==(o=d.value)?void 0:o.kind)!==R.CachedRouteKind.APP_ROUTE)throw Object.defineProperty(Error(`Invariant: app-route received invalid cache entry ${null==d||null==(i=d.value)?void 0:i.kind}`),"__NEXT_ERROR_CODE",{value:"E701",enumerable:!1,configurable:!0});H||t.setHeader("x-nextjs-cache",x?"REVALIDATED":d.isMiss?"MISS":d.isStale?"STALE":"HIT"),S&&t.setHeader("Cache-Control","private, no-cache, no-store, max-age=0, must-revalidate");let l=(0,T.fromNodeOutgoingHttpHeaders)(d.value.headers);return H&&X||l.delete(N.NEXT_CACHE_TAGS_HEADER),!d.cacheControl||t.getHeader("Cache-Control")||l.get("Cache-Control")||l.set("Cache-Control",(0,c.getCacheControlHeader)(d.cacheControl)),await (0,p.sendResponse)(Y,z,new Response(d.value.body,{headers:l,status:d.value.status||200})),null};M&&P?await i(P):(n=q.getActiveScopeSpan(),await q.withPropagatedContext(e.headers,()=>q.trace(l.BaseServerSpan.handleRequest,{spanName:`${G} ${L}`,kind:o.SpanKind.SERVER,attributes:{"http.method":G,"http.target":e.url}},i),void 0,!M))}catch(t){if(t instanceof _.NoFallbackError||await A.onRequestError(e,t,{routerKind:"App Router",routePath:b,routeType:"route",revalidateReason:(0,E.getRevalidateReason)({isStaticGeneration:j,isOnDemandRevalidate:x})},!1,U),X)throw t;return await (0,p.sendResponse)(Y,z,new Response(null,{status:500})),null}}e.s(["handler",0,U,"patchFetch",0,function(){return(0,r.patchFetch)({workAsyncStorage:g,workUnitAsyncStorage:S})},"routeModule",0,A,"serverHooks",0,m,"workAsyncStorage",0,g,"workUnitAsyncStorage",0,S],61525)}];

//# sourceMappingURL=%5Broot-of-the-server%5D__0pthc3s._.js.map