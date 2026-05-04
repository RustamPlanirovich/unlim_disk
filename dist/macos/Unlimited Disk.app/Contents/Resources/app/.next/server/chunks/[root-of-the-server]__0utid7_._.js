module.exports=[50377,e=>{"use strict";var t=e.i(22734),r=e.i(14747);let a=r.default.join(process.cwd(),"data"),n=r.default.join(a,"app.log");function s(e,r,s,i){var o={ts:new Date().toISOString(),level:e,module:r,message:s,...i?{meta:i}:{}};try{t.default.existsSync(a)||t.default.mkdirSync(a,{recursive:!0});try{t.default.existsSync(n)&&t.default.statSync(n).size>=0xa00000&&t.default.renameSync(n,n+".1")}catch{}t.default.appendFileSync(n,JSON.stringify(o)+"\n","utf-8")}catch{}}e.s(["createLogger",0,function(e){return{debug:(t,r)=>s("debug",e,t,r),info:(t,r)=>s("info",e,t,r),warn:(t,r)=>s("warn",e,t,r),error:(t,r)=>s("error",e,t,r)}}])},18622,(e,t,r)=>{t.exports=e.x("next/dist/compiled/next-server/app-page-turbo.runtime.prod.js",()=>require("next/dist/compiled/next-server/app-page-turbo.runtime.prod.js"))},32319,(e,t,r)=>{t.exports=e.x("next/dist/server/app-render/work-unit-async-storage.external.js",()=>require("next/dist/server/app-render/work-unit-async-storage.external.js"))},56704,(e,t,r)=>{t.exports=e.x("next/dist/server/app-render/work-async-storage.external.js",()=>require("next/dist/server/app-render/work-async-storage.external.js"))},24725,(e,t,r)=>{t.exports=e.x("next/dist/server/app-render/after-task-async-storage.external.js",()=>require("next/dist/server/app-render/after-task-async-storage.external.js"))},70406,(e,t,r)=>{t.exports=e.x("next/dist/compiled/@opentelemetry/api",()=>require("next/dist/compiled/@opentelemetry/api"))},24361,(e,t,r)=>{t.exports=e.x("util",()=>require("util"))},14747,(e,t,r)=>{t.exports=e.x("path",()=>require("path"))},93695,(e,t,r)=>{t.exports=e.x("next/dist/shared/lib/no-fallback-error.external.js",()=>require("next/dist/shared/lib/no-fallback-error.external.js"))},22734,(e,t,r)=>{t.exports=e.x("fs",()=>require("fs"))},85148,(e,t,r)=>{t.exports=e.x("better-sqlite3-90e2652d1716b047",()=>require("better-sqlite3-90e2652d1716b047"))},41750,e=>{"use strict";var t=e.i(22734),r=e.i(14747),a=e.i(85148);let n=r.default.join(process.cwd(),"data"),s=r.default.join(n,"app-state.db"),i=r.default.join(n,"settings.json"),o=r.default.join(n,"groups.json"),u=r.default.join(n,"share-tokens.json"),d=r.default.join(n,"chunk-sessions.json"),p=r.default.join(n,"upload-queue.json"),l="settings-json-import-v1",E="groups-json-import-v1",c="share-tokens-json-import-v1",T="chunk-sessions-json-import-v1",N="upload-queue-json-import-v1",_="upload-queue-startup-recovery-v1",R=null;function L(e){try{if(!t.default.existsSync(e))return null;return JSON.parse(t.default.readFileSync(e,"utf-8"))}catch{return null}}function f(e,t,r,a){e.prepare(`PRAGMA table_info(${t})`).all().some(e=>e.name===r)||e.exec(`ALTER TABLE ${t} ADD COLUMN ${r} ${a}`)}function g(e,t){return!!e.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get(t)}function h(e,t){e.prepare(`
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
  `),f(e,"share_tokens","target_type","TEXT NOT NULL DEFAULT 'folder'"),f(e,"share_tokens","file_id","INTEGER"),f(e,"chunk_sessions","chunk_size","INTEGER"),!function(e){if(g(e,l))return;if(e.prepare("SELECT COUNT(*) AS count FROM app_settings").get().count>0)return h(e,l);let t=L(i);if(!t)return;let r=["botToken","notifyChatId","botReceiverEnabled"],a=e.prepare(`
    INSERT OR REPLACE INTO app_settings (key, value_json, updated_at)
    VALUES (?, ?, ?)
  `),n=Date.now();e.transaction(()=>{for(let e of r){let r=t[e];void 0!==r&&a.run(e,JSON.stringify(r),n)}h(e,l)})()}(r=R),function(e){if(g(e,E))return;if(e.prepare("SELECT COUNT(*) AS count FROM groups").get().count>0)return h(e,E);let t=L(o);if(!t?.groups?.length)return;let r=e.prepare(`
    INSERT OR REPLACE INTO groups (id, name, role, created_at, updated_at)
    VALUES (@id, @name, @role, @createdAt, @updatedAt)
  `),a=Date.now();e.transaction(()=>{for(let e of t.groups)r.run({id:e.id,name:e.name,role:e.role,createdAt:a,updatedAt:a});h(e,E)})()}(r),function(e){if(g(e,c))return;if(e.prepare("SELECT COUNT(*) AS count FROM share_tokens").get().count>0)return h(e,c);let t=L(u);if(!t?.length)return;let r=e.prepare(`
    INSERT OR REPLACE INTO share_tokens (token, target_type, folder_path, file_id, group_id, expires_at, created_at, revoked_at)
    VALUES (@token, @targetType, @folderPath, @fileId, @groupId, @expiresAt, @createdAt, NULL)
  `);e.transaction(()=>{for(let e of t)r.run({...e,targetType:e.targetType??"folder",fileId:e.fileId??null});h(e,c)})()}(r),function(e){if(g(e,T))return;let t=e.prepare("SELECT COUNT(*) AS count FROM chunk_sessions").get(),r=e.prepare("SELECT COUNT(*) AS count FROM chunk_session_messages").get();if(t.count>0||r.count>0)return h(e,T);let a=L(d);if(!a||0===Object.keys(a).length)return;let n=e.prepare(`
    INSERT OR REPLACE INTO chunk_sessions (
      upload_id, filename, path, mime_type, original_size, total_chunks, chunk_size, status, created_at, updated_at
    ) VALUES (
      @uploadId, @filename, @path, @mimeType, @originalSize, @totalChunks, @chunkSize, @status, @createdAt, @updatedAt
    )
  `),s=e.prepare(`
    INSERT OR REPLACE INTO chunk_session_messages (upload_id, chunk_index, message_id)
    VALUES (?, ?, ?)
  `);e.transaction(()=>{for(let e of Object.values(a))for(let[t,r]of(n.run({...e,chunkSize:e.chunkSize??null}),Object.entries(e.chunkMessageIds)))s.run(e.uploadId,Number(t),r);h(e,T)})()}(r),function(e){if(g(e,N))return;if(e.prepare("SELECT COUNT(*) AS count FROM upload_queue").get().count>0)return h(e,N);let t=L(p);if(!t?.length)return;let r=e.prepare(`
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
    `).run(Date.now()),h(r,_)})(),R)}])},54799,(e,t,r)=>{t.exports=e.x("crypto",()=>require("crypto"))},38068,e=>{"use strict";e.i(47499);var t=e.i(93993),r=e.i(706);let a=Number(process.env.TELEGRAM_API_ID),n=process.env.TELEGRAM_API_HASH,s=process.env.TELEGRAM_SESSION,i=null,o=null,u=async()=>i?(i.connected||await i.connect(),i):o||(o=(async()=>{if(!a||!n)throw Error("Missing Telegram API credentials. Please check .env.local");if(!s)throw Error("Missing TELEGRAM_SESSION. Please run `node src/scripts/login.js` to authenticate with your phone number and generate a session string.");let e=new r.StringSession(s),o=new t.TelegramClient(e,a,n,{connectionRetries:5});if(await o.connect(),!await o.checkAuthorization())throw Error("The session string is invalid or expired. Please re-run the login script.");return await o.getDialogs({limit:500}),i=o,o})());e.s(["getTelegramClient",0,u])},75418,e=>{"use strict";var t=e.i(89171);let r=(0,e.i(50377).createLogger)("api");e.s(["handleApiError",0,function(e,a){let n=e instanceof Error?e.message:String(e),s=e instanceof Error?e.stack:void 0;return r.error(`[${a}] Unhandled error`,{message:n,stack:s}),t.NextResponse.json({error:"Internal server error"},{status:500})}])},19057,e=>{"use strict";var t=e.i(22734),r=e.i(14747),a=e.i(85148);let n=r.default.join(process.cwd(),"data"),s=r.default.join(n,"backup-events.db"),i=null;e.s(["getBackupEventsDbPath",0,function(){return s},"insertBackupEvent",0,function(e){(i?i:(t.default.existsSync(n)||t.default.mkdirSync(n,{recursive:!0}),(i=new a.default(s)).pragma("journal_mode = WAL"),i.pragma("foreign_keys = ON"),i.exec(`
    CREATE TABLE IF NOT EXISTS backup_events (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      message_id INTEGER,
      timestamp INTEGER NOT NULL,
      filename TEXT,
      path TEXT,
      payload_json TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_backup_events_group_ts
      ON backup_events(group_id, timestamp DESC);
  `),i)).prepare(`
    INSERT OR REPLACE INTO backup_events (
      id, group_id, event_type, message_id, timestamp, filename, path, payload_json
    ) VALUES (
      @id, @groupId, @eventType, @messageId, @timestamp, @filename, @path, @payloadJson
    )
  `).run({id:e.id,groupId:e.groupId,eventType:e.eventType,messageId:e.messageId??null,timestamp:e.timestamp,filename:e.filename??null,path:e.path??null,payloadJson:JSON.stringify(e.payload)})}])},36997,69813,e=>{"use strict";var t=e.i(22734),r=e.i(14747);let a=r.default.join(process.cwd(),"data"),n=r.default.join(a,"backup.log");e.s(["logBackupEvent",0,function(e,r,s={}){var i;i=JSON.stringify({timestamp:Date.now(),level:e,event:r,details:s}),t.default.existsSync(a)||t.default.mkdirSync(a,{recursive:!0}),t.default.appendFileSync(n,`${i}
`,"utf-8")}],36997);var s=e.i(38068);async function i(e,t={}){let r,a=process.env.TELEGRAM_BACKUP_GROUP_ID||process.env.TELEGRAM_GROUP_ID;if(!a)return;let n=await (0,s.getTelegramClient)();await n.sendMessage(a,{message:(r=[`Backup: ${e}`],"string"==typeof t.sourceGroupId&&r.push(`Source: ${t.sourceGroupId}`),Array.isArray(t.targetGroupIds)&&t.targetGroupIds.length>0&&r.push(`Targets: ${t.targetGroupIds.join(", ")}`),"string"==typeof t.status&&r.push(`Status: ${t.status}`),"string"==typeof t.currentFile&&t.currentFile&&r.push(`File: ${t.currentFile}`),"string"==typeof t.error&&t.error&&r.push(`Error: ${t.error}`),r.join("\n"))})}e.s(["notifyBackupEvent",0,i],69813)},63678,e=>{"use strict";var t=e.i(47909),r=e.i(74017),a=e.i(96250),n=e.i(59756),s=e.i(61916),i=e.i(74677),o=e.i(69741),u=e.i(16795),d=e.i(87718),p=e.i(95169),l=e.i(47587),E=e.i(66012),c=e.i(70101),T=e.i(26937),N=e.i(10372),_=e.i(93695);e.i(52474);var R=e.i(220),L=e.i(89171),f=e.i(36997),g=e.i(69813),h=e.i(19057),I=e.i(54799),O=e.i(41750),A=e.i(75418);async function m(){try{let e=(0,O.getStateDb)();if(!e.transaction(()=>{let t=e.prepare("SELECT status FROM backup_state WHERE id = 1").get();return!!t&&"running"===t.status&&(e.prepare("UPDATE backup_state SET status = 'paused', updated_at = ? WHERE id = 1").run(Date.now()),!0)})())return L.NextResponse.json({error:"No running backup to pause"},{status:400});let t={status:"paused"};return(0,f.logBackupEvent)("warn","backup_paused",t),(0,h.insertBackupEvent)({id:(0,I.randomUUID)(),groupId:"backup",eventType:"backup_paused",timestamp:Date.now(),payload:t}),(0,g.notifyBackupEvent)("paused",{status:"paused"}).catch(()=>{}),L.NextResponse.json({ok:!0})}catch(e){return(0,A.handleApiError)(e,"backup/pause POST")}}e.s(["POST",0,m],83842);var S=e.i(83842);let v=new t.AppRouteRouteModule({definition:{kind:r.RouteKind.APP_ROUTE,page:"/api/backup/pause/route",pathname:"/api/backup/pause",filename:"route",bundlePath:""},distDir:".next",relativeProjectDir:"",resolvedPagePath:"[project]/src/app/api/backup/pause/route.ts",nextConfigOutput:"standalone",userland:S,...{}}),{workAsyncStorage:y,workUnitAsyncStorage:U,serverHooks:x}=v;async function k(e,t,a){a.requestMeta&&(0,n.setRequestMeta)(e,a.requestMeta),v.isDev&&(0,n.addRequestMeta)(e,"devRequestTimingInternalsEnd",process.hrtime.bigint());let L="/api/backup/pause/route";L=L.replace(/\/index$/,"")||"/";let f=await v.prepare(e,t,{srcPage:L,multiZoneDraftMode:!1});if(!f)return t.statusCode=400,t.end("Bad Request"),null==a.waitUntil||a.waitUntil.call(a,Promise.resolve()),null;let{buildId:g,params:h,nextConfig:I,parsedUrl:O,isDraftMode:A,prerenderManifest:m,routerServerContext:S,isOnDemandRevalidate:y,revalidateOnlyGenerated:U,resolvedPathname:x,clientReferenceManifest:k,serverActionsManifest:C}=f,b=(0,o.normalizeAppPath)(L),w=!!(m.dynamicRoutes[b]||m.routes[x]),X=async()=>((null==S?void 0:S.render404)?await S.render404(e,t,O,!1):t.end("This page could not be found"),null);if(w&&!A){let e=!!m.routes[x],t=m.dynamicRoutes[b];if(t&&!1===t.fallback&&!e){if(I.adapterPath)return await X();throw new _.NoFallbackError}}let P=null;!w||v.isDev||A||(P="/index"===(P=x)?"/":P);let D=!0===v.isDev||!w,G=w&&!D;C&&k&&(0,i.setManifestsSingleton)({page:L,clientReferenceManifest:k,serverActionsManifest:C});let j=e.method||"GET",F=(0,s.getTracer)(),q=F.getActiveScopeSpan(),M=!!(null==S?void 0:S.isWrappedByNextServer),B=!!(0,n.getRequestMeta)(e,"minimalMode"),H=(0,n.getRequestMeta)(e,"incrementalCache")||await v.getIncrementalCache(e,I,m,B);null==H||H.resetRequestCache(),globalThis.__incrementalCache=H;let K={params:h,previewProps:m.preview,renderOpts:{experimental:{authInterrupts:!!I.experimental.authInterrupts},cacheComponents:!!I.cacheComponents,supportsDynamicResponse:D,incrementalCache:H,cacheLifeProfiles:I.cacheLife,waitUntil:a.waitUntil,onClose:e=>{t.on("close",e)},onAfterTaskError:void 0,onInstrumentationRequestError:(t,r,a,n)=>v.onRequestError(e,t,a,n,S)},sharedContext:{buildId:g}},Y=new u.NodeNextRequest(e),$=new u.NodeNextResponse(t),z=d.NextRequestAdapter.fromNodeNextRequest(Y,(0,d.signalFromNodeResponse)(t));try{let n,i=async e=>v.handle(z,K).finally(()=>{if(!e)return;e.setAttributes({"http.status_code":t.statusCode,"next.rsc":!1});let r=F.getRootSpanAttributes();if(!r)return;if(r.get("next.span_type")!==p.BaseServerSpan.handleRequest)return void console.warn(`Unexpected root span type '${r.get("next.span_type")}'. Please report this Next.js issue https://github.com/vercel/next.js`);let a=r.get("next.route");if(a){let t=`${j} ${a}`;e.setAttributes({"next.route":a,"http.route":a,"next.span_name":t}),e.updateName(t),n&&n!==e&&(n.setAttribute("http.route",a),n.updateName(t))}else e.updateName(`${j} ${L}`)}),o=async n=>{var s,o;let u=async({previousCacheEntry:r})=>{try{if(!B&&y&&U&&!r)return t.statusCode=404,t.setHeader("x-nextjs-cache","REVALIDATED"),t.end("This page could not be found"),null;let s=await i(n);e.fetchMetrics=K.renderOpts.fetchMetrics;let o=K.renderOpts.pendingWaitUntil;o&&a.waitUntil&&(a.waitUntil(o),o=void 0);let u=K.renderOpts.collectedTags;if(!w)return await (0,E.sendResponse)(Y,$,s,K.renderOpts.pendingWaitUntil),null;{let e=await s.blob(),t=(0,c.toNodeOutgoingHttpHeaders)(s.headers);u&&(t[N.NEXT_CACHE_TAGS_HEADER]=u),!t["content-type"]&&e.type&&(t["content-type"]=e.type);let r=void 0!==K.renderOpts.collectedRevalidate&&!(K.renderOpts.collectedRevalidate>=N.INFINITE_CACHE)&&K.renderOpts.collectedRevalidate,a=void 0===K.renderOpts.collectedExpire||K.renderOpts.collectedExpire>=N.INFINITE_CACHE?void 0:K.renderOpts.collectedExpire;return{value:{kind:R.CachedRouteKind.APP_ROUTE,status:s.status,body:Buffer.from(await e.arrayBuffer()),headers:t},cacheControl:{revalidate:r,expire:a}}}}catch(t){throw(null==r?void 0:r.isStale)&&await v.onRequestError(e,t,{routerKind:"App Router",routePath:L,routeType:"route",revalidateReason:(0,l.getRevalidateReason)({isStaticGeneration:G,isOnDemandRevalidate:y})},!1,S),t}},d=await v.handleResponse({req:e,nextConfig:I,cacheKey:P,routeKind:r.RouteKind.APP_ROUTE,isFallback:!1,prerenderManifest:m,isRoutePPREnabled:!1,isOnDemandRevalidate:y,revalidateOnlyGenerated:U,responseGenerator:u,waitUntil:a.waitUntil,isMinimalMode:B});if(!w)return null;if((null==d||null==(s=d.value)?void 0:s.kind)!==R.CachedRouteKind.APP_ROUTE)throw Object.defineProperty(Error(`Invariant: app-route received invalid cache entry ${null==d||null==(o=d.value)?void 0:o.kind}`),"__NEXT_ERROR_CODE",{value:"E701",enumerable:!1,configurable:!0});B||t.setHeader("x-nextjs-cache",y?"REVALIDATED":d.isMiss?"MISS":d.isStale?"STALE":"HIT"),A&&t.setHeader("Cache-Control","private, no-cache, no-store, max-age=0, must-revalidate");let p=(0,c.fromNodeOutgoingHttpHeaders)(d.value.headers);return B&&w||p.delete(N.NEXT_CACHE_TAGS_HEADER),!d.cacheControl||t.getHeader("Cache-Control")||p.get("Cache-Control")||p.set("Cache-Control",(0,T.getCacheControlHeader)(d.cacheControl)),await (0,E.sendResponse)(Y,$,new Response(d.value.body,{headers:p,status:d.value.status||200})),null};M&&q?await o(q):(n=F.getActiveScopeSpan(),await F.withPropagatedContext(e.headers,()=>F.trace(p.BaseServerSpan.handleRequest,{spanName:`${j} ${L}`,kind:s.SpanKind.SERVER,attributes:{"http.method":j,"http.target":e.url}},o),void 0,!M))}catch(t){if(t instanceof _.NoFallbackError||await v.onRequestError(e,t,{routerKind:"App Router",routePath:b,routeType:"route",revalidateReason:(0,l.getRevalidateReason)({isStaticGeneration:G,isOnDemandRevalidate:y})},!1,S),w)throw t;return await (0,E.sendResponse)(Y,$,new Response(null,{status:500})),null}}e.s(["handler",0,k,"patchFetch",0,function(){return(0,a.patchFetch)({workAsyncStorage:y,workUnitAsyncStorage:U})},"routeModule",0,v,"serverHooks",0,x,"workAsyncStorage",0,y,"workUnitAsyncStorage",0,U],63678)}];

//# sourceMappingURL=%5Broot-of-the-server%5D__0utid7_._.js.map