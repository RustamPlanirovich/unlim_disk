module.exports=[75418,e=>{"use strict";var t=e.i(89171);let a=(0,e.i(50377).createLogger)("api");e.s(["handleApiError",0,function(e,n){let r=e instanceof Error?e.message:String(e),s=e instanceof Error?e.stack:void 0;return a.error(`[${n}] Unhandled error`,{message:r,stack:s}),t.NextResponse.json({error:"Internal server error"},{status:500})}])},59220,e=>{"use strict";var t=e.i(22734),a=e.i(14747);let n=a.default.join(process.cwd(),"data"),r=a.default.join(n,"upload-errors.log");e.s(["logUploadEvent",0,function(e,a,s){try{t.default.existsSync(n)||t.default.mkdirSync(n,{recursive:!0});let i=JSON.stringify({ts:new Date().toISOString(),level:e,message:a,...s?{meta:s}:{}});t.default.appendFileSync(r,`${i}
`,"utf-8")}catch{}}])},58717,e=>{"use strict";var t=e.i(41750);function a(e,t){let a={};for(let e of t)a[e.chunk_index]=e.message_id;return{uploadId:e.upload_id,filename:e.filename,path:e.path,mimeType:e.mime_type,originalSize:e.original_size,totalChunks:e.total_chunks,...null!==e.chunk_size?{chunkSize:e.chunk_size}:{},chunkMessageIds:a,status:e.status,createdAt:e.created_at,updatedAt:e.updated_at}}function n(e){return(0,t.getStateDb)().prepare(`
    SELECT chunk_index, message_id
    FROM chunk_session_messages
    WHERE upload_id = ?
    ORDER BY chunk_index ASC
  `).all(e)}function r(e){return 0===e.length?0:Math.max(...e.map(e=>e.chunk_index))+1}function s(e){let r=(0,t.getStateDb)().prepare(`
    SELECT upload_id, filename, path, mime_type, original_size, total_chunks, chunk_size, status, created_at, updated_at
    FROM chunk_sessions
    WHERE upload_id = ?
  `).get(e);return r?a(r,n(e)):null}function i(e){let t=n(e.uploadId);return Math.max(e.totalChunks,r(t))}function u(e,t){return(void 0===t.filename||e.filename===t.filename)&&(void 0===t.path||e.path===t.path)&&(void 0===t.originalSize||e.originalSize===t.originalSize)&&(void 0===t.chunkSize||void 0===e.chunkSize||e.chunkSize===t.chunkSize)&&(void 0===t.totalChunks||i(e)===t.totalChunks)&&!0}function d(e){return n(e).map(e=>e.message_id)}e.s(["deleteSession",0,function(e){let a=(0,t.getStateDb)();a.transaction(e=>{a.prepare("DELETE FROM chunk_session_messages WHERE upload_id = ?").run(e),a.prepare("DELETE FROM chunk_sessions WHERE upload_id = ?").run(e)})(e)},"findLatestCompletedSessionChunkIds",0,function(e,a,n){let r=(0,t.getStateDb)().prepare(`
    SELECT upload_id
    FROM chunk_sessions
    WHERE filename = ? AND path = ? AND original_size = ? AND status = 'completed'
    ORDER BY updated_at DESC
    LIMIT 1
  `).get(e,a,n);if(!r)return null;let s=d(r.upload_id);return s.length>0?s:null},"findLatestResumableSession",0,function(e){for(let r of(0,t.getStateDb)().prepare(`
    SELECT upload_id, filename, path, mime_type, original_size, total_chunks, chunk_size, status, created_at, updated_at
    FROM chunk_sessions
    WHERE filename = ?
      AND path = ?
      AND original_size = ?
      AND status = 'uploading'
    ORDER BY updated_at DESC
    LIMIT 10
  `).all(e.filename,e.path,e.originalSize)){let t=a(r,n(r.upload_id));if(u(t,e))return t}return null},"getAllSessionChunkIds",0,d,"getCompletedChunkIds",0,function(e){let t=n(e.uploadId),a=Math.max(e.totalChunks,r(t)),s={};for(let e of t)s[e.chunk_index]=e.message_id;let i=[];for(let e=0;e<a;e++){let t=s[e];if(void 0===t)return null;i.push(t)}return i},"getSession",0,s,"getSessionExpectedTotalChunks",0,i,"isSessionCompatible",0,u,"markSessionCanceled",0,function(e){(0,t.getStateDb)().prepare(`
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
    `).run(e,t,a),r.prepare("UPDATE chunk_sessions SET updated_at = ? WHERE upload_id = ?").run(Date.now(),e),s(e)):null)(e,a,n)},"updateSessionTotalChunks",0,function(e,a){(0,t.getStateDb)().prepare(`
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
  `);a.transaction(e=>{let t=Date.now();for(let[a,s]of(n.run({...e,chunkSize:e.chunkSize??null,updatedAt:t}),Object.entries(e.chunkMessageIds)))r.run(e.uploadId,Number(a),s)})(e)}])},81378,e=>{"use strict";let t=new Map;function a(){let e=Date.now()-216e5;for(let[a,n]of t.entries())n<e&&t.delete(a)}e.s(["isUploadCancellationRequested",0,function(e){return a(),t.has(e)},"requestUploadCancellation",0,function(e){a(),t.set(e,Date.now())}])},24395,e=>{"use strict";var t=e.i(54799),a=e.i(50377),n=e.i(41750);let r=(0,a.createLogger)("UploadQueue");function s(e){let t={id:e.id,filename:e.filename,path:e.path,size:e.size,mimeType:e.mime_type,priority:e.priority,status:e.status,retryCount:e.retry_count,createdAt:e.created_at};return null!==e.error_message&&(t.errorMessage=e.error_message),null!==e.chunk_index&&(t.chunkIndex=e.chunk_index),null!==e.total_chunks&&(t.totalChunks=e.total_chunks),null!==e.upload_id&&(t.uploadId=e.upload_id),null!==e.batch_id&&(t.batchId=e.batch_id),null!==e.started_at&&(t.startedAt=e.started_at),null!==e.completed_at&&(t.completedAt=e.completed_at),t}class i{database=(0,n.getStateDb)();addToQueue(e,a){let n=a||t.default.randomUUID(),s=[],i=this.database.prepare(`
      INSERT INTO upload_queue (
        id, filename, path, size, mime_type, priority, status, retry_count, error_message,
        chunk_index, total_chunks, upload_id, batch_id, created_at, started_at, completed_at, updated_at
      ) VALUES (
        @id, @filename, @path, @size, @mimeType, @priority, @status, @retryCount, @errorMessage,
        @chunkIndex, @totalChunks, @uploadId, @batchId, @createdAt, @startedAt, @completedAt, @updatedAt
      )
    `);return this.database.transaction(e=>{for(let a of e){let e=Date.now(),r={id:t.default.randomUUID(),filename:a.filename,path:a.path,size:a.size,mimeType:a.mimeType,priority:a.priority||0,status:"pending",retryCount:0,batchId:n,createdAt:e};void 0!==a.chunkIndex&&(r.chunkIndex=a.chunkIndex),void 0!==a.totalChunks&&(r.totalChunks=a.totalChunks),void 0!==a.uploadId&&(r.uploadId=a.uploadId),i.run({...r,errorMessage:null,startedAt:null,completedAt:null,updatedAt:e}),s.push(r.id)}})(e),r.info(`Added ${e.length} files to queue`,{batchId:n}),s}getNextPending(){return this.database.transaction(()=>{let e=this.database.prepare(`
        SELECT id, filename, path, size, mime_type, priority, status, retry_count, error_message,
               chunk_index, total_chunks, upload_id, batch_id, created_at, started_at, completed_at
        FROM upload_queue
        WHERE status = 'pending'
        ORDER BY priority DESC, created_at ASC
        LIMIT 1
      `).get();if(!e)return null;let t=Date.now();this.database.prepare(`
        UPDATE upload_queue
        SET status = 'processing', started_at = ?, updated_at = ?, error_message = NULL
        WHERE id = ? AND status = 'pending'
      `).run(t,t,e.id);let a=this.database.prepare(`
        SELECT id, filename, path, size, mime_type, priority, status, retry_count, error_message,
               chunk_index, total_chunks, upload_id, batch_id, created_at, started_at, completed_at
        FROM upload_queue
        WHERE id = ?
      `).get(e.id);return"processing"!==a.status?null:s(a)})()}updateStatus(e,t,a){let n=this.getItem(e);if(!n)return void r.warn(`Item ${e} not found`);let s=Date.now(),i="failed"===t?n.retryCount+1:n.retryCount,u="processing"===t?n.startedAt??s:n.startedAt??null,d="completed"===t?s:"pending"===t||"processing"===t||"paused"===t||"deferred"===t?null:n.completedAt??null;this.database.prepare(`
      UPDATE upload_queue
      SET status = ?,
          retry_count = ?,
          error_message = ?,
          started_at = ?,
          completed_at = ?,
          updated_at = ?
      WHERE id = ?
    `).run(t,i,a??null,u,d,s,e)}getItem(e){let t=this.database.prepare(`
      SELECT id, filename, path, size, mime_type, priority, status, retry_count, error_message,
             chunk_index, total_chunks, upload_id, batch_id, created_at, started_at, completed_at
      FROM upload_queue
      WHERE id = ?
    `).get(e);return t?s(t):null}getStats(){let e=this.database.prepare(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
        SUM(CASE WHEN status = 'processing' THEN 1 ELSE 0 END) AS processing,
        SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed,
        SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
      FROM upload_queue
    `).get();return{total:e.total,pending:e.pending??0,processing:e.processing??0,completed:e.completed??0,failed:e.failed??0}}getByBatchId(e){return this.database.prepare(`
      SELECT id, filename, path, size, mime_type, priority, status, retry_count, error_message,
             chunk_index, total_chunks, upload_id, batch_id, created_at, started_at, completed_at
      FROM upload_queue
      WHERE batch_id = ?
      ORDER BY created_at ASC
    `).all(e).map(s)}retryFailed(){let e=this.database.prepare(`
      UPDATE upload_queue
      SET status = 'pending', error_message = NULL, started_at = NULL, completed_at = NULL, updated_at = ?
      WHERE status = 'failed' AND retry_count < ?
    `).run(Date.now(),3);return e.changes>0&&r.info(`Retrying ${e.changes} failed items`),e.changes}pauseBatch(e){let t=Date.now(),a=e?this.database.prepare(`
          UPDATE upload_queue
          SET status = 'paused', updated_at = ?
          WHERE batch_id = ? AND status = 'pending'
        `).run(t,e):this.database.prepare(`
          UPDATE upload_queue
          SET status = 'paused', updated_at = ?
          WHERE status = 'pending'
        `).run(t);return a.changes>0&&r.info(`Paused ${a.changes} items`),a.changes}resumeBatch(e){let t=Date.now(),a=e?this.database.prepare(`
          UPDATE upload_queue
          SET status = 'pending', error_message = NULL, completed_at = NULL, updated_at = ?
          WHERE batch_id = ? AND status IN ('paused', 'deferred')
        `).run(t,e):this.database.prepare(`
          UPDATE upload_queue
          SET status = 'pending', error_message = NULL, completed_at = NULL, updated_at = ?
          WHERE status IN ('paused', 'deferred')
        `).run(t);return a.changes>0&&r.info(`Resumed ${a.changes} items`),a.changes}deferPending(e){let t=Date.now(),a=e?this.database.prepare(`
          UPDATE upload_queue
          SET status = 'deferred', updated_at = ?
          WHERE batch_id = ? AND status = 'pending'
        `).run(t,e):this.database.prepare(`
          UPDATE upload_queue
          SET status = 'deferred', updated_at = ?
          WHERE status = 'pending'
        `).run(t);return a.changes>0&&r.info(`Deferred ${a.changes} items`),a.changes}clearCompleted(e=864e5){let t=Date.now()-e,a=this.database.prepare(`
      DELETE FROM upload_queue
      WHERE status = 'completed' AND completed_at IS NOT NULL AND completed_at < ?
    `).run(t);return a.changes>0&&r.info(`Cleared ${a.changes} completed items`),a.changes}removeItem(e){return this.database.prepare("DELETE FROM upload_queue WHERE id = ?").run(e).changes>0}removeByUploadId(e){return this.database.prepare("DELETE FROM upload_queue WHERE upload_id = ?").run(e).changes}clearAll(){this.database.prepare("DELETE FROM upload_queue").run(),r.info("Cleared all items")}getAllItems(){return this.database.prepare(`
      SELECT id, filename, path, size, mime_type, priority, status, retry_count, error_message,
             chunk_index, total_chunks, upload_id, batch_id, created_at, started_at, completed_at
      FROM upload_queue
      ORDER BY created_at ASC
    `).all().map(s)}}let u=null;e.s(["getUploadQueue",0,function(){return u||(u=new i),u}])},71937,e=>{"use strict";var t=e.i(47909),a=e.i(74017),n=e.i(96250),r=e.i(59756),s=e.i(61916),i=e.i(74677),u=e.i(69741),d=e.i(16795),o=e.i(87718),l=e.i(95169),p=e.i(47587),c=e.i(66012),h=e.i(70101),_=e.i(26937),E=e.i(10372),m=e.i(93695);e.i(52474);var g=e.i(220),f=e.i(89171),R=e.i(93993),S=e.i(85140),k=e.i(38068),A=e.i(26648),T=e.i(58717),C=e.i(81378),D=e.i(24395),y=e.i(21343),N=e.i(59220),v=e.i(75418);async function b(e,t){if(0===t.length)return;let a=await (0,k.getTelegramClient)();for(let n=0;n<t.length;n+=100){let r=t.slice(n,n+100);await a.invoke(new R.Api.channels.DeleteMessages({channel:e,id:r}))}}async function I(e){try{let t=await e.json(),a=function(e){if("string"!=typeof e)return null;let t=e.trim();return t.length>0?t:null}(t.uploadId),n="string"==typeof t.groupId&&t.groupId.trim()?t.groupId.trim():(0,S.getActiveGroupId)();if(!a)return f.NextResponse.json({error:"uploadId required"},{status:400});if(!n)return f.NextResponse.json({error:"No active group"},{status:400});(0,C.requestUploadCancellation)(a);let r=(0,D.getUploadQueue)().removeByUploadId(a),s=(0,T.getSession)(a);if(!s)return f.NextResponse.json({success:!0,uploadId:a,deletedChunks:0,queueRemoved:r,sessionRemoved:!1});let i=[...new Set((0,T.getAllSessionChunkIds)(a))];(0,T.markSessionCanceled)(a);try{await b(n,i)}catch(e){return(0,N.logUploadEvent)("error","Failed to delete canceled upload chunks from Telegram",{uploadId:a,filename:s.filename,path:s.path,chunks:i.length,message:e instanceof Error?e.message:String(e)}),f.NextResponse.json({error:"Failed to delete uploaded chunks from Telegram"},{status:502})}return(0,y.removeItems)(n,i),(0,T.deleteSession)(a),(0,A.invalidateMessageCache)(),(0,N.logUploadEvent)("info","Canceled chunked upload and cleaned up chunks",{uploadId:a,filename:s.filename,path:s.path,chunks:i.length,queueRemoved:r}),f.NextResponse.json({success:!0,uploadId:a,deletedChunks:i.length,queueRemoved:r,sessionRemoved:!0})}catch(e){return(0,v.handleApiError)(e,"upload/cancel POST")}}e.s(["POST",0,I],19263);var x=e.i(19263);let w=new t.AppRouteRouteModule({definition:{kind:a.RouteKind.APP_ROUTE,page:"/api/upload/cancel/route",pathname:"/api/upload/cancel",filename:"route",bundlePath:""},distDir:".next",relativeProjectDir:"",resolvedPagePath:"[project]/src/app/api/upload/cancel/route.ts",nextConfigOutput:"standalone",userland:x,...{}}),{workAsyncStorage:U,workUnitAsyncStorage:O,serverHooks:L}=w;async function H(e,t,n){n.requestMeta&&(0,r.setRequestMeta)(e,n.requestMeta),w.isDev&&(0,r.addRequestMeta)(e,"devRequestTimingInternalsEnd",process.hrtime.bigint());let f="/api/upload/cancel/route";f=f.replace(/\/index$/,"")||"/";let R=await w.prepare(e,t,{srcPage:f,multiZoneDraftMode:!1});if(!R)return t.statusCode=400,t.end("Bad Request"),null==n.waitUntil||n.waitUntil.call(n,Promise.resolve()),null;let{buildId:S,params:k,nextConfig:A,parsedUrl:T,isDraftMode:C,prerenderManifest:D,routerServerContext:y,isOnDemandRevalidate:N,revalidateOnlyGenerated:v,resolvedPathname:b,clientReferenceManifest:I,serverActionsManifest:x}=R,U=(0,u.normalizeAppPath)(f),O=!!(D.dynamicRoutes[U]||D.routes[b]),L=async()=>((null==y?void 0:y.render404)?await y.render404(e,t,T,!1):t.end("This page could not be found"),null);if(O&&!C){let e=!!D.routes[b],t=D.dynamicRoutes[U];if(t&&!1===t.fallback&&!e){if(A.adapterPath)return await L();throw new m.NoFallbackError}}let H=null;!O||w.isDev||C||(H="/index"===(H=b)?"/":H);let M=!0===w.isDev||!O,P=O&&!M;x&&I&&(0,i.setManifestsSingleton)({page:f,clientReferenceManifest:I,serverActionsManifest:x});let q=e.method||"GET",z=(0,s.getTracer)(),W=z.getActiveScopeSpan(),F=!!(null==y?void 0:y.isWrappedByNextServer),B=!!(0,r.getRequestMeta)(e,"minimalMode"),$=(0,r.getRequestMeta)(e,"incrementalCache")||await w.getIncrementalCache(e,A,D,B);null==$||$.resetRequestCache(),globalThis.__incrementalCache=$;let j={params:k,previewProps:D.preview,renderOpts:{experimental:{authInterrupts:!!A.experimental.authInterrupts},cacheComponents:!!A.cacheComponents,supportsDynamicResponse:M,incrementalCache:$,cacheLifeProfiles:A.cacheLife,waitUntil:n.waitUntil,onClose:e=>{t.on("close",e)},onAfterTaskError:void 0,onInstrumentationRequestError:(t,a,n,r)=>w.onRequestError(e,t,n,r,y)},sharedContext:{buildId:S}},K=new d.NodeNextRequest(e),V=new d.NodeNextResponse(t),Y=o.NextRequestAdapter.fromNodeNextRequest(K,(0,o.signalFromNodeResponse)(t));try{let r,i=async e=>w.handle(Y,j).finally(()=>{if(!e)return;e.setAttributes({"http.status_code":t.statusCode,"next.rsc":!1});let a=z.getRootSpanAttributes();if(!a)return;if(a.get("next.span_type")!==l.BaseServerSpan.handleRequest)return void console.warn(`Unexpected root span type '${a.get("next.span_type")}'. Please report this Next.js issue https://github.com/vercel/next.js`);let n=a.get("next.route");if(n){let t=`${q} ${n}`;e.setAttributes({"next.route":n,"http.route":n,"next.span_name":t}),e.updateName(t),r&&r!==e&&(r.setAttribute("http.route",n),r.updateName(t))}else e.updateName(`${q} ${f}`)}),u=async r=>{var s,u;let d=async({previousCacheEntry:a})=>{try{if(!B&&N&&v&&!a)return t.statusCode=404,t.setHeader("x-nextjs-cache","REVALIDATED"),t.end("This page could not be found"),null;let s=await i(r);e.fetchMetrics=j.renderOpts.fetchMetrics;let u=j.renderOpts.pendingWaitUntil;u&&n.waitUntil&&(n.waitUntil(u),u=void 0);let d=j.renderOpts.collectedTags;if(!O)return await (0,c.sendResponse)(K,V,s,j.renderOpts.pendingWaitUntil),null;{let e=await s.blob(),t=(0,h.toNodeOutgoingHttpHeaders)(s.headers);d&&(t[E.NEXT_CACHE_TAGS_HEADER]=d),!t["content-type"]&&e.type&&(t["content-type"]=e.type);let a=void 0!==j.renderOpts.collectedRevalidate&&!(j.renderOpts.collectedRevalidate>=E.INFINITE_CACHE)&&j.renderOpts.collectedRevalidate,n=void 0===j.renderOpts.collectedExpire||j.renderOpts.collectedExpire>=E.INFINITE_CACHE?void 0:j.renderOpts.collectedExpire;return{value:{kind:g.CachedRouteKind.APP_ROUTE,status:s.status,body:Buffer.from(await e.arrayBuffer()),headers:t},cacheControl:{revalidate:a,expire:n}}}}catch(t){throw(null==a?void 0:a.isStale)&&await w.onRequestError(e,t,{routerKind:"App Router",routePath:f,routeType:"route",revalidateReason:(0,p.getRevalidateReason)({isStaticGeneration:P,isOnDemandRevalidate:N})},!1,y),t}},o=await w.handleResponse({req:e,nextConfig:A,cacheKey:H,routeKind:a.RouteKind.APP_ROUTE,isFallback:!1,prerenderManifest:D,isRoutePPREnabled:!1,isOnDemandRevalidate:N,revalidateOnlyGenerated:v,responseGenerator:d,waitUntil:n.waitUntil,isMinimalMode:B});if(!O)return null;if((null==o||null==(s=o.value)?void 0:s.kind)!==g.CachedRouteKind.APP_ROUTE)throw Object.defineProperty(Error(`Invariant: app-route received invalid cache entry ${null==o||null==(u=o.value)?void 0:u.kind}`),"__NEXT_ERROR_CODE",{value:"E701",enumerable:!1,configurable:!0});B||t.setHeader("x-nextjs-cache",N?"REVALIDATED":o.isMiss?"MISS":o.isStale?"STALE":"HIT"),C&&t.setHeader("Cache-Control","private, no-cache, no-store, max-age=0, must-revalidate");let l=(0,h.fromNodeOutgoingHttpHeaders)(o.value.headers);return B&&O||l.delete(E.NEXT_CACHE_TAGS_HEADER),!o.cacheControl||t.getHeader("Cache-Control")||l.get("Cache-Control")||l.set("Cache-Control",(0,_.getCacheControlHeader)(o.cacheControl)),await (0,c.sendResponse)(K,V,new Response(o.value.body,{headers:l,status:o.value.status||200})),null};F&&W?await u(W):(r=z.getActiveScopeSpan(),await z.withPropagatedContext(e.headers,()=>z.trace(l.BaseServerSpan.handleRequest,{spanName:`${q} ${f}`,kind:s.SpanKind.SERVER,attributes:{"http.method":q,"http.target":e.url}},u),void 0,!F))}catch(t){if(t instanceof m.NoFallbackError||await w.onRequestError(e,t,{routerKind:"App Router",routePath:U,routeType:"route",revalidateReason:(0,p.getRevalidateReason)({isStaticGeneration:P,isOnDemandRevalidate:N})},!1,y),O)throw t;return await (0,c.sendResponse)(K,V,new Response(null,{status:500})),null}}e.s(["handler",0,H,"patchFetch",0,function(){return(0,n.patchFetch)({workAsyncStorage:U,workUnitAsyncStorage:O})},"routeModule",0,w,"serverHooks",0,L,"workAsyncStorage",0,U,"workUnitAsyncStorage",0,O],71937)}];

//# sourceMappingURL=_0foty9z._.js.map