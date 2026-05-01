module.exports=[24361,(e,t,a)=>{t.exports=e.x("util",()=>require("util"))},54799,(e,t,a)=>{t.exports=e.x("crypto",()=>require("crypto"))},38068,e=>{"use strict";var t=e.i(93993),a=e.i(706);let n=Number(process.env.TELEGRAM_API_ID),i=process.env.TELEGRAM_API_HASH,s=process.env.TELEGRAM_SESSION,r=null,d=null,l=async()=>r?(r.connected||await r.connect(),r):d||(d=(async()=>{if(!n||!i)throw Error("Missing Telegram API credentials. Please check .env.local");if(!s)throw Error("Missing TELEGRAM_SESSION. Please run `node src/scripts/login.js` to authenticate with your phone number and generate a session string.");let e=new a.StringSession(s),d=new t.TelegramClient(e,n,i,{connectionRetries:5});if(await d.connect(),!await d.checkAuthorization())throw Error("The session string is invalid or expired. Please re-run the login script.");return await d.getDialogs({limit:500}),r=d,d})());e.s(["getTelegramClient",0,l])},50377,e=>{"use strict";var t=e.i(22734),a=e.i(14747);let n=a.default.join(process.cwd(),"data"),i=a.default.join(n,"app.log");function s(e,a,s,r){var d={ts:new Date().toISOString(),level:e,module:a,message:s,...r?{meta:r}:{}};try{t.default.existsSync(n)||t.default.mkdirSync(n,{recursive:!0});try{t.default.existsSync(i)&&t.default.statSync(i).size>=0xa00000&&t.default.renameSync(i,i+".1")}catch{}t.default.appendFileSync(i,JSON.stringify(d)+"\n","utf-8")}catch{}}e.s(["createLogger",0,function(e){return{debug:(t,a)=>s("debug",e,t,a),info:(t,a)=>s("info",e,t,a),warn:(t,a)=>s("warn",e,t,a),error:(t,a)=>s("error",e,t,a)}}])},75418,e=>{"use strict";var t=e.i(89171);let a=(0,e.i(50377).createLogger)("api");e.s(["handleApiError",0,function(e,n){let i=e instanceof Error?e.message:String(e),s=e instanceof Error?e.stack:void 0;return a.error(`[${n}] Unhandled error`,{message:i,stack:s}),t.NextResponse.json({error:"Internal server error"},{status:500})}])},58717,e=>{"use strict";var t=e.i(41750);function a(e,t){let a={};for(let e of t)a[e.chunk_index]=e.message_id;return{uploadId:e.upload_id,filename:e.filename,path:e.path,mimeType:e.mime_type,originalSize:e.original_size,totalChunks:e.total_chunks,...null!==e.chunk_size?{chunkSize:e.chunk_size}:{},chunkMessageIds:a,status:e.status,createdAt:e.created_at,updatedAt:e.updated_at}}function n(e){return(0,t.getStateDb)().prepare(`
    SELECT chunk_index, message_id
    FROM chunk_session_messages
    WHERE upload_id = ?
    ORDER BY chunk_index ASC
  `).all(e)}function i(e){return 0===e.length?0:Math.max(...e.map(e=>e.chunk_index))+1}function s(e){let i=(0,t.getStateDb)().prepare(`
    SELECT upload_id, filename, path, mime_type, original_size, total_chunks, chunk_size, status, created_at, updated_at
    FROM chunk_sessions
    WHERE upload_id = ?
  `).get(e);return i?a(i,n(e)):null}function r(e){let t=n(e.uploadId);return Math.max(e.totalChunks,i(t))}function d(e,t){return(void 0===t.filename||e.filename===t.filename)&&(void 0===t.path||e.path===t.path)&&(void 0===t.originalSize||e.originalSize===t.originalSize)&&(void 0===t.chunkSize||void 0===e.chunkSize||e.chunkSize===t.chunkSize)&&(void 0===t.totalChunks||r(e)===t.totalChunks)&&!0}function l(e){return n(e).map(e=>e.message_id)}e.s(["deleteSession",0,function(e){let a=(0,t.getStateDb)();a.transaction(e=>{a.prepare("DELETE FROM chunk_session_messages WHERE upload_id = ?").run(e),a.prepare("DELETE FROM chunk_sessions WHERE upload_id = ?").run(e)})(e)},"findLatestCompletedSessionChunkIds",0,function(e,a,n){let i=(0,t.getStateDb)().prepare(`
    SELECT upload_id
    FROM chunk_sessions
    WHERE filename = ? AND path = ? AND original_size = ? AND status = 'completed'
    ORDER BY updated_at DESC
    LIMIT 1
  `).get(e,a,n);if(!i)return null;let s=l(i.upload_id);return s.length>0?s:null},"findLatestResumableSession",0,function(e){for(let i of(0,t.getStateDb)().prepare(`
    SELECT upload_id, filename, path, mime_type, original_size, total_chunks, chunk_size, status, created_at, updated_at
    FROM chunk_sessions
    WHERE filename = ?
      AND path = ?
      AND original_size = ?
      AND status = 'uploading'
    ORDER BY updated_at DESC
    LIMIT 10
  `).all(e.filename,e.path,e.originalSize)){let t=a(i,n(i.upload_id));if(d(t,e))return t}return null},"getAllSessionChunkIds",0,l,"getCompletedChunkIds",0,function(e){let t=n(e.uploadId),a=Math.max(e.totalChunks,i(t)),s={};for(let e of t)s[e.chunk_index]=e.message_id;let r=[];for(let e=0;e<a;e++){let t=s[e];if(void 0===t)return null;r.push(t)}return r},"getSession",0,s,"getSessionExpectedTotalChunks",0,r,"isSessionCompatible",0,d,"markSessionCanceled",0,function(e){(0,t.getStateDb)().prepare(`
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
  `).run(a)},"recordChunk",0,function(e,a,n){let i=(0,t.getStateDb)();return i.transaction((e,t,a)=>i.prepare("SELECT 1 FROM chunk_sessions WHERE upload_id = ?").get(e)?(i.prepare(`
      INSERT OR REPLACE INTO chunk_session_messages (upload_id, chunk_index, message_id)
      VALUES (?, ?, ?)
    `).run(e,t,a),i.prepare("UPDATE chunk_sessions SET updated_at = ? WHERE upload_id = ?").run(Date.now(),e),s(e)):null)(e,a,n)},"updateSessionTotalChunks",0,function(e,a){(0,t.getStateDb)().prepare(`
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
  `),i=a.prepare(`
    INSERT OR REPLACE INTO chunk_session_messages (upload_id, chunk_index, message_id)
    VALUES (?, ?, ?)
  `);a.transaction(e=>{let t=Date.now();for(let[a,s]of(n.run({...e,chunkSize:e.chunkSize??null,updatedAt:t}),Object.entries(e.chunkMessageIds)))i.run(e.uploadId,Number(a),s)})(e)}])},44369,e=>{"use strict";e.s(["invalidateDiskIndexCache",()=>f,"loadDiskIndex",()=>S,"rebuildDiskIndex",()=>R,"saveDiskIndex",()=>y]);var t=e.i(22734),a=e.i(14747),n=e.i(38068),i=e.i(76107),s=e.i(93993),r=e.i(70422),d=e.i(21343);let l=a.default.join(process.cwd(),"data"),u=JSON.stringify({type:"disk-index-db"}),o="disk.db";function c(e){return a.default.join(l,`disk-index-meta-${e.replace(/[^a-zA-Z0-9_-]/g,"_")}.json`)}function p(e){let n=a.default.join(l,"disk-index-meta.json"),i=c(e);try{if(t.default.existsSync(i))return JSON.parse(t.default.readFileSync(i,"utf-8"));if(t.default.existsSync(n)){let a=JSON.parse(t.default.readFileSync(n,"utf-8"));return h(e,a),a}}catch{}return(0,r.getDiskMeta)(e)}function h(e,a){t.default.existsSync(l)||t.default.mkdirSync(l,{recursive:!0});let n=c(e),i=n+".tmp";t.default.writeFileSync(i,JSON.stringify(a,null,2),"utf-8"),t.default.renameSync(i,n),(0,r.setDiskMeta)(e,a.indexMessageId)}let m=new Map;function f(e){e?m.delete(e):m.clear()}function g(e,t){m.set(e,{index:t,updatedAt:Date.now()})}async function _(e){let a=await (0,n.getTelegramClient)(),i=(await a.getMessages(e,{limit:1e3})).find(e=>{try{return e.message&&JSON.parse(e.message)?.type==="disk-index-db"}catch{return!1}});if(!i?.media)return!1;let s=await a.downloadMedia(i,{});if(!s)return!1;let d=(0,r.getDiskDbPath)(),u=d+".restore-tmp";t.default.existsSync(l)||t.default.mkdirSync(l,{recursive:!0});let o=Buffer.isBuffer(s)?s:Buffer.from(s);for(let e of(t.default.writeFileSync(u,o),(0,r.closeDb)(),t.default.renameSync(u,d),["-wal","-shm"]))try{t.default.unlinkSync(d+e)}catch{}return(0,r.getDb)(),!0}async function E(e){((0,r.getDb)(),!(0,r.isDiskDbEmpty)()||await _(e))?function(e){try{let t=(0,d.purgeExpired)(e);if(0===t.length)return;(0,n.getTelegramClient)().then(a=>a.invoke(new s.Api.channels.DeleteMessages({channel:e,id:t}))).catch(()=>{})}catch{}}(e):p(e)||await R(e)}async function S(e){var t;let a,n,i;await E(e);let s=(a=m.get(e))?Date.now()-a.updatedAt>3e4?(m.delete(e),null):a.index:null;if(s)return s;if((0,r.isDiskDbEmpty)()){let a=(t=p(e)?.indexMessageId??0,{version:1,updatedAt:Date.now(),indexMessageId:t,items:{"/":[]}});return g(e,a),a}let d=((0,r.getDb)(),n=(0,r.getDb)().prepare("SELECT * FROM items WHERE group_id = ? ORDER BY path, date, id").all(e),i=p(e),(0,r.rowsToDiskIndex)(e,n,i?.indexMessageId??0));return g(e,d),d}async function k(e){let a=await (0,n.getTelegramClient)(),d=t.default.readFileSync((0,r.getDiskDbPath)()),l=new i.CustomFile(o,d.length,"",d),c=await a.uploadFile({file:l,workers:1,maxBufferSize:d.length+1}),m=p(e);if(m?.indexMessageId)try{await a.invoke(new s.Api.channels.DeleteMessages({channel:e,id:[m.indexMessageId]}))}catch{}let f=(await a.sendFile(e,{file:c,caption:u,forceDocument:!0,attributes:[new s.Api.DocumentAttributeFilename({fileName:o})]})).id;h(e,{indexMessageId:f})}async function y(e,t){let a=(0,r.diskIndexToRows)(t,e);(0,r.replaceGroupItems)(t,a),g(t,e),await k(t)}async function R(e){let t=await (0,n.getTelegramClient)(),a=await t.getMessages(e,{limit:1e3}),i=[];for(let e of a)try{if(e.message){let t=JSON.parse(e.message);t?.type==="disk-index-db"&&i.push(e.id)}}catch{}let s=p(e)?.indexMessageId??i[0]??0,d={version:1,updatedAt:Date.now(),indexMessageId:s,items:{"/":[]}},l={};for(let e of a){if(i.includes(e.id))continue;let t={type:"file",filename:"Unknown",path:"/"};try{if(e.message){let a=JSON.parse(e.message);a&&"object"==typeof a&&(t={...t,...a})}}catch{t.filename=e.message||"Unknown"}if(!e.media&&"folder"===t.type){let a=t.path||"/";d.items[a]||(d.items[a]=[]),d.items[a].push({id:e.id,type:"folder",name:t.name,path:a,date:e.date});continue}if(e.media&&(e.media.document||e.media.photo)){let a=e.media.document,n=e.media.photo;if(t.path||(t.path="/"),"Unknown"===t.filename)if(a){let e=a.attributes?.find(e=>"DocumentAttributeFilename"===e.className);e&&(t.filename=e.fileName)}else n&&(t.filename=`Photo_${e.id}.jpg`);let i=parseInt(a?.size||"0"),s=a?.mimeType||(n?"image/jpeg":"application/octet-stream");if(t.uploadId)l[t.uploadId]||(l[t.uploadId]={id:e.id,type:"file",filename:t.originalFilename||t.filename,path:t.path,description:t.description,author:t.author,year:t.year,coverUrl:t.coverUrl,category:t.category,size:t.originalSize||i,date:e.date,mimeType:t.mimeType||s,isChunked:!0,chunks:[]}),l[t.uploadId].chunks.push({index:t.chunkIndex??0,id:e.id});else{let a=t.path;d.items[a]||(d.items[a]=[]),d.items[a].push({id:e.id,type:"file",filename:t.filename,path:a,description:t.description,author:t.author,year:t.year,coverUrl:t.coverUrl,category:t.category,size:i,date:e.date,mimeType:s})}}}for(let e of Object.values(l)){e.chunks.sort((e,t)=>e.index-t.index),e.chunkIds=e.chunks.map(e=>e.id),delete e.chunks;let t=e.path;d.items[t]||(d.items[t]=[]),d.items[t].push(e)}for(let e of Object.keys(d.items).filter(e=>"/"!==e)){let t=e.split("/").filter(Boolean);for(let e=0;e<t.length;e++){let a=0===e?"/":"/"+t.slice(0,e).join("/"),n=t[e];if(!n)continue;d.items[a]||(d.items[a]=[]);let i=d.items[a];if(i&&!i.some(e=>"folder"===e.type&&e.name===n)){let e=-Math.abs((a+"/"+n).split("").reduce((e,t)=>Math.imul(31,e)+t.charCodeAt(0)|0,0))-1;i.push({id:e,type:"folder",name:n,path:a,date:0})}}}return(0,r.replaceGroupItems)(e,Object.values(d.items).flat()),g(e,d),await k(e),d}},21343,e=>{"use strict";e.s(["addFolder",()=>i,"addItem",()=>n,"getFolderChildCount",()=>c,"getFolderChildIds",()=>p,"getTrash",()=>l,"moveItems",()=>m,"purgeByIds",()=>o,"purgeExpired",()=>u,"removeItems",()=>s,"renameItem",()=>h,"restoreItems",()=>d,"softRemoveItems",()=>r]);var t=e.i(70422),a=e.i(44369);function n(e,n){(0,t.upsertItems)(e,[n]),(0,a.invalidateDiskIndexCache)(e)}function i(e,n,i,s,r){(0,t.addFolderRecord)(e,{id:s,type:"folder",name:n,path:i,date:r}),(0,a.invalidateDiskIndexCache)(e)}function s(e,n){(0,t.deleteItems)(e,n),(0,a.invalidateDiskIndexCache)(e)}function r(e,n){(0,t.softDeleteItems)(e,n,Date.now()),(0,a.invalidateDiskIndexCache)(e)}function d(e,n){(0,t.restoreItemsDb)(e,n),(0,a.invalidateDiskIndexCache)(e)}function l(e){return(0,t.getTrashedItems)(e)}function u(e){let n=(0,t.purgeExpiredItems)(e);return n.length>0&&(0,a.invalidateDiskIndexCache)(e),n}function o(e,n){(0,t.purgeItemsByIds)(e,n),n.length>0&&(0,a.invalidateDiskIndexCache)(e)}function c(e,a){return(0,t.getLiveChildCount)(e,a)}function p(e,a){return(0,t.getLiveChildIds)(e,a)}function h(e,n,i){(0,t.renameItem)(e,n,i),(0,a.invalidateDiskIndexCache)(e)}function m(e,n,i,s){(0,t.moveItems)(e,n,i,s),(0,a.invalidateDiskIndexCache)(e)}},26648,e=>{"use strict";let t=null,a=new Map,n=null;e.s(["addCachedMessages",0,function(e){t&&(t.messages=[...e,...t.messages],t.totalCount+=e.length,t.timestamp=Date.now())},"invalidateMessageCache",0,function(){t=null,a.clear(),n&&(clearInterval(n),n=null)},"updateCachedMessages",0,function(e){if(!t)return;let a=new Set(e.map(e=>e.id));t.messages=t.messages.map(t=>a.has(t.id)&&e.find(e=>e.id===t.id)||t),t.timestamp=Date.now()}])},59220,e=>{"use strict";var t=e.i(22734),a=e.i(14747);let n=a.default.join(process.cwd(),"data"),i=a.default.join(n,"upload-errors.log");e.s(["logUploadEvent",0,function(e,a,s){try{t.default.existsSync(n)||t.default.mkdirSync(n,{recursive:!0});let r=JSON.stringify({ts:new Date().toISOString(),level:e,message:a,...s?{meta:s}:{}});t.default.appendFileSync(i,`${r}
`,"utf-8")}catch{}}])},81378,e=>{"use strict";let t=new Map;function a(){let e=Date.now()-216e5;for(let[a,n]of t.entries())n<e&&t.delete(a)}e.s(["isUploadCancellationRequested",0,function(e){return a(),t.has(e)},"requestUploadCancellation",0,function(e){a(),t.set(e,Date.now())}])},24395,e=>{"use strict";var t=e.i(54799),a=e.i(50377),n=e.i(41750);let i=(0,a.createLogger)("UploadQueue");function s(e){let t={id:e.id,filename:e.filename,path:e.path,size:e.size,mimeType:e.mime_type,priority:e.priority,status:e.status,retryCount:e.retry_count,createdAt:e.created_at};return null!==e.error_message&&(t.errorMessage=e.error_message),null!==e.chunk_index&&(t.chunkIndex=e.chunk_index),null!==e.total_chunks&&(t.totalChunks=e.total_chunks),null!==e.upload_id&&(t.uploadId=e.upload_id),null!==e.batch_id&&(t.batchId=e.batch_id),null!==e.started_at&&(t.startedAt=e.started_at),null!==e.completed_at&&(t.completedAt=e.completed_at),t}class r{database=(0,n.getStateDb)();addToQueue(e,a){let n=a||t.default.randomUUID(),s=[],r=this.database.prepare(`
      INSERT INTO upload_queue (
        id, filename, path, size, mime_type, priority, status, retry_count, error_message,
        chunk_index, total_chunks, upload_id, batch_id, created_at, started_at, completed_at, updated_at
      ) VALUES (
        @id, @filename, @path, @size, @mimeType, @priority, @status, @retryCount, @errorMessage,
        @chunkIndex, @totalChunks, @uploadId, @batchId, @createdAt, @startedAt, @completedAt, @updatedAt
      )
    `);return this.database.transaction(e=>{for(let a of e){let e=Date.now(),i={id:t.default.randomUUID(),filename:a.filename,path:a.path,size:a.size,mimeType:a.mimeType,priority:a.priority||0,status:"pending",retryCount:0,batchId:n,createdAt:e};void 0!==a.chunkIndex&&(i.chunkIndex=a.chunkIndex),void 0!==a.totalChunks&&(i.totalChunks=a.totalChunks),void 0!==a.uploadId&&(i.uploadId=a.uploadId),r.run({...i,errorMessage:null,startedAt:null,completedAt:null,updatedAt:e}),s.push(i.id)}})(e),i.info(`Added ${e.length} files to queue`,{batchId:n}),s}getNextPending(){return this.database.transaction(()=>{let e=this.database.prepare(`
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
      `).get(e.id);return"processing"!==a.status?null:s(a)})()}updateStatus(e,t,a){let n=this.getItem(e);if(!n)return void i.warn(`Item ${e} not found`);let s=Date.now(),r="failed"===t?n.retryCount+1:n.retryCount,d="processing"===t?n.startedAt??s:n.startedAt??null,l="completed"===t?s:"pending"===t||"processing"===t||"paused"===t||"deferred"===t?null:n.completedAt??null;this.database.prepare(`
      UPDATE upload_queue
      SET status = ?,
          retry_count = ?,
          error_message = ?,
          started_at = ?,
          completed_at = ?,
          updated_at = ?
      WHERE id = ?
    `).run(t,r,a??null,d,l,s,e)}getItem(e){let t=this.database.prepare(`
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
    `).run(Date.now(),3);return e.changes>0&&i.info(`Retrying ${e.changes} failed items`),e.changes}pauseBatch(e){let t=Date.now(),a=e?this.database.prepare(`
          UPDATE upload_queue
          SET status = 'paused', updated_at = ?
          WHERE batch_id = ? AND status = 'pending'
        `).run(t,e):this.database.prepare(`
          UPDATE upload_queue
          SET status = 'paused', updated_at = ?
          WHERE status = 'pending'
        `).run(t);return a.changes>0&&i.info(`Paused ${a.changes} items`),a.changes}resumeBatch(e){let t=Date.now(),a=e?this.database.prepare(`
          UPDATE upload_queue
          SET status = 'pending', error_message = NULL, completed_at = NULL, updated_at = ?
          WHERE batch_id = ? AND status IN ('paused', 'deferred')
        `).run(t,e):this.database.prepare(`
          UPDATE upload_queue
          SET status = 'pending', error_message = NULL, completed_at = NULL, updated_at = ?
          WHERE status IN ('paused', 'deferred')
        `).run(t);return a.changes>0&&i.info(`Resumed ${a.changes} items`),a.changes}deferPending(e){let t=Date.now(),a=e?this.database.prepare(`
          UPDATE upload_queue
          SET status = 'deferred', updated_at = ?
          WHERE batch_id = ? AND status = 'pending'
        `).run(t,e):this.database.prepare(`
          UPDATE upload_queue
          SET status = 'deferred', updated_at = ?
          WHERE status = 'pending'
        `).run(t);return a.changes>0&&i.info(`Deferred ${a.changes} items`),a.changes}clearCompleted(e=864e5){let t=Date.now()-e,a=this.database.prepare(`
      DELETE FROM upload_queue
      WHERE status = 'completed' AND completed_at IS NOT NULL AND completed_at < ?
    `).run(t);return a.changes>0&&i.info(`Cleared ${a.changes} completed items`),a.changes}removeItem(e){return this.database.prepare("DELETE FROM upload_queue WHERE id = ?").run(e).changes>0}removeByUploadId(e){return this.database.prepare("DELETE FROM upload_queue WHERE upload_id = ?").run(e).changes}clearAll(){this.database.prepare("DELETE FROM upload_queue").run(),i.info("Cleared all items")}getAllItems(){return this.database.prepare(`
      SELECT id, filename, path, size, mime_type, priority, status, retry_count, error_message,
             chunk_index, total_chunks, upload_id, batch_id, created_at, started_at, completed_at
      FROM upload_queue
      ORDER BY created_at ASC
    `).all().map(s)}}let d=null;e.s(["getUploadQueue",0,function(){return d||(d=new r),d}])},71937,e=>{"use strict";var t=e.i(47909),a=e.i(74017),n=e.i(96250),i=e.i(59756),s=e.i(61916),r=e.i(74677),d=e.i(69741),l=e.i(16795),u=e.i(87718),o=e.i(95169),c=e.i(47587),p=e.i(66012),h=e.i(70101),m=e.i(26937),f=e.i(10372),g=e.i(93695);e.i(52474);var _=e.i(220),E=e.i(89171),S=e.i(93993),k=e.i(85140),y=e.i(38068),R=e.i(26648),D=e.i(58717),I=e.i(81378),C=e.i(24395),A=e.i(21343),v=e.i(59220),T=e.i(75418);async function w(e,t){if(0===t.length)return;let a=await (0,y.getTelegramClient)();for(let n=0;n<t.length;n+=100){let i=t.slice(n,n+100);await a.invoke(new S.Api.channels.DeleteMessages({channel:e,id:i}))}}async function x(e){try{let t=await e.json(),a=function(e){if("string"!=typeof e)return null;let t=e.trim();return t.length>0?t:null}(t.uploadId),n="string"==typeof t.groupId&&t.groupId.trim()?t.groupId.trim():(0,k.getActiveGroupId)();if(!a)return E.NextResponse.json({error:"uploadId required"},{status:400});if(!n)return E.NextResponse.json({error:"No active group"},{status:400});(0,I.requestUploadCancellation)(a);let i=(0,C.getUploadQueue)().removeByUploadId(a),s=(0,D.getSession)(a);if(!s)return E.NextResponse.json({success:!0,uploadId:a,deletedChunks:0,queueRemoved:i,sessionRemoved:!1});let r=[...new Set((0,D.getAllSessionChunkIds)(a))];(0,D.markSessionCanceled)(a);try{await w(n,r)}catch(e){return(0,v.logUploadEvent)("error","Failed to delete canceled upload chunks from Telegram",{uploadId:a,filename:s.filename,path:s.path,chunks:r.length,message:e instanceof Error?e.message:String(e)}),E.NextResponse.json({error:"Failed to delete uploaded chunks from Telegram"},{status:502})}return(0,A.removeItems)(n,r),(0,D.deleteSession)(a),(0,R.invalidateMessageCache)(),(0,v.logUploadEvent)("info","Canceled chunked upload and cleaned up chunks",{uploadId:a,filename:s.filename,path:s.path,chunks:r.length,queueRemoved:i}),E.NextResponse.json({success:!0,uploadId:a,deletedChunks:r.length,queueRemoved:i,sessionRemoved:!0})}catch(e){return(0,T.handleApiError)(e,"upload/cancel POST")}}e.s(["POST",0,x],19263);var b=e.i(19263);let N=new t.AppRouteRouteModule({definition:{kind:a.RouteKind.APP_ROUTE,page:"/api/upload/cancel/route",pathname:"/api/upload/cancel",filename:"route",bundlePath:""},distDir:".next",relativeProjectDir:"",resolvedPagePath:"[project]/src/app/api/upload/cancel/route.ts",nextConfigOutput:"standalone",userland:b,...{}}),{workAsyncStorage:M,workUnitAsyncStorage:O,serverHooks:U}=N;async function L(e,t,n){n.requestMeta&&(0,i.setRequestMeta)(e,n.requestMeta),N.isDev&&(0,i.addRequestMeta)(e,"devRequestTimingInternalsEnd",process.hrtime.bigint());let E="/api/upload/cancel/route";E=E.replace(/\/index$/,"")||"/";let S=await N.prepare(e,t,{srcPage:E,multiZoneDraftMode:!1});if(!S)return t.statusCode=400,t.end("Bad Request"),null==n.waitUntil||n.waitUntil.call(n,Promise.resolve()),null;let{buildId:k,params:y,nextConfig:R,parsedUrl:D,isDraftMode:I,prerenderManifest:C,routerServerContext:A,isOnDemandRevalidate:v,revalidateOnlyGenerated:T,resolvedPathname:w,clientReferenceManifest:x,serverActionsManifest:b}=S,M=(0,d.normalizeAppPath)(E),O=!!(C.dynamicRoutes[M]||C.routes[w]),U=async()=>((null==A?void 0:A.render404)?await A.render404(e,t,D,!1):t.end("This page could not be found"),null);if(O&&!I){let e=!!C.routes[w],t=C.dynamicRoutes[M];if(t&&!1===t.fallback&&!e){if(R.adapterPath)return await U();throw new g.NoFallbackError}}let L=null;!O||N.isDev||I||(L="/index"===(L=w)?"/":L);let H=!0===N.isDev||!O,P=O&&!H;b&&x&&(0,r.setManifestsSingleton)({page:E,clientReferenceManifest:x,serverActionsManifest:b});let F=e.method||"GET",z=(0,s.getTracer)(),q=z.getActiveScopeSpan(),W=!!(null==A?void 0:A.isWrappedByNextServer),j=!!(0,i.getRequestMeta)(e,"minimalMode"),B=(0,i.getRequestMeta)(e,"incrementalCache")||await N.getIncrementalCache(e,R,C,j);null==B||B.resetRequestCache(),globalThis.__incrementalCache=B;let $={params:y,previewProps:C.preview,renderOpts:{experimental:{authInterrupts:!!R.experimental.authInterrupts},cacheComponents:!!R.cacheComponents,supportsDynamicResponse:H,incrementalCache:B,cacheLifeProfiles:R.cacheLife,waitUntil:n.waitUntil,onClose:e=>{t.on("close",e)},onAfterTaskError:void 0,onInstrumentationRequestError:(t,a,n,i)=>N.onRequestError(e,t,n,i,A)},sharedContext:{buildId:k}},G=new l.NodeNextRequest(e),J=new l.NodeNextResponse(t),K=u.NextRequestAdapter.fromNodeNextRequest(G,(0,u.signalFromNodeResponse)(t));try{let i,r=async e=>N.handle(K,$).finally(()=>{if(!e)return;e.setAttributes({"http.status_code":t.statusCode,"next.rsc":!1});let a=z.getRootSpanAttributes();if(!a)return;if(a.get("next.span_type")!==o.BaseServerSpan.handleRequest)return void console.warn(`Unexpected root span type '${a.get("next.span_type")}'. Please report this Next.js issue https://github.com/vercel/next.js`);let n=a.get("next.route");if(n){let t=`${F} ${n}`;e.setAttributes({"next.route":n,"http.route":n,"next.span_name":t}),e.updateName(t),i&&i!==e&&(i.setAttribute("http.route",n),i.updateName(t))}else e.updateName(`${F} ${E}`)}),d=async i=>{var s,d;let l=async({previousCacheEntry:a})=>{try{if(!j&&v&&T&&!a)return t.statusCode=404,t.setHeader("x-nextjs-cache","REVALIDATED"),t.end("This page could not be found"),null;let s=await r(i);e.fetchMetrics=$.renderOpts.fetchMetrics;let d=$.renderOpts.pendingWaitUntil;d&&n.waitUntil&&(n.waitUntil(d),d=void 0);let l=$.renderOpts.collectedTags;if(!O)return await (0,p.sendResponse)(G,J,s,$.renderOpts.pendingWaitUntil),null;{let e=await s.blob(),t=(0,h.toNodeOutgoingHttpHeaders)(s.headers);l&&(t[f.NEXT_CACHE_TAGS_HEADER]=l),!t["content-type"]&&e.type&&(t["content-type"]=e.type);let a=void 0!==$.renderOpts.collectedRevalidate&&!($.renderOpts.collectedRevalidate>=f.INFINITE_CACHE)&&$.renderOpts.collectedRevalidate,n=void 0===$.renderOpts.collectedExpire||$.renderOpts.collectedExpire>=f.INFINITE_CACHE?void 0:$.renderOpts.collectedExpire;return{value:{kind:_.CachedRouteKind.APP_ROUTE,status:s.status,body:Buffer.from(await e.arrayBuffer()),headers:t},cacheControl:{revalidate:a,expire:n}}}}catch(t){throw(null==a?void 0:a.isStale)&&await N.onRequestError(e,t,{routerKind:"App Router",routePath:E,routeType:"route",revalidateReason:(0,c.getRevalidateReason)({isStaticGeneration:P,isOnDemandRevalidate:v})},!1,A),t}},u=await N.handleResponse({req:e,nextConfig:R,cacheKey:L,routeKind:a.RouteKind.APP_ROUTE,isFallback:!1,prerenderManifest:C,isRoutePPREnabled:!1,isOnDemandRevalidate:v,revalidateOnlyGenerated:T,responseGenerator:l,waitUntil:n.waitUntil,isMinimalMode:j});if(!O)return null;if((null==u||null==(s=u.value)?void 0:s.kind)!==_.CachedRouteKind.APP_ROUTE)throw Object.defineProperty(Error(`Invariant: app-route received invalid cache entry ${null==u||null==(d=u.value)?void 0:d.kind}`),"__NEXT_ERROR_CODE",{value:"E701",enumerable:!1,configurable:!0});j||t.setHeader("x-nextjs-cache",v?"REVALIDATED":u.isMiss?"MISS":u.isStale?"STALE":"HIT"),I&&t.setHeader("Cache-Control","private, no-cache, no-store, max-age=0, must-revalidate");let o=(0,h.fromNodeOutgoingHttpHeaders)(u.value.headers);return j&&O||o.delete(f.NEXT_CACHE_TAGS_HEADER),!u.cacheControl||t.getHeader("Cache-Control")||o.get("Cache-Control")||o.set("Cache-Control",(0,m.getCacheControlHeader)(u.cacheControl)),await (0,p.sendResponse)(G,J,new Response(u.value.body,{headers:o,status:u.value.status||200})),null};W&&q?await d(q):(i=z.getActiveScopeSpan(),await z.withPropagatedContext(e.headers,()=>z.trace(o.BaseServerSpan.handleRequest,{spanName:`${F} ${E}`,kind:s.SpanKind.SERVER,attributes:{"http.method":F,"http.target":e.url}},d),void 0,!W))}catch(t){if(t instanceof g.NoFallbackError||await N.onRequestError(e,t,{routerKind:"App Router",routePath:M,routeType:"route",revalidateReason:(0,c.getRevalidateReason)({isStaticGeneration:P,isOnDemandRevalidate:v})},!1,A),O)throw t;return await (0,p.sendResponse)(G,J,new Response(null,{status:500})),null}}e.s(["handler",0,L,"patchFetch",0,function(){return(0,n.patchFetch)({workAsyncStorage:M,workUnitAsyncStorage:O})},"routeModule",0,N,"serverHooks",0,U,"workAsyncStorage",0,M,"workUnitAsyncStorage",0,O],71937)}];

//# sourceMappingURL=%5Broot-of-the-server%5D__0ss00d0._.js.map