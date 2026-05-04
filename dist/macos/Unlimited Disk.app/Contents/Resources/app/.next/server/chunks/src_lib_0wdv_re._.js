module.exports=[53452,e=>{"use strict";let t=/[<>:"|?*\x00-\x1f]/;class a extends Error{constructor(e){super(e),this.name="ValidationError"}}function i(e,i){if(!e)throw new a("absolute"===i?"Path is required":"Relative path is required");if(e.length>4096)throw new a("Path exceeds maximum length of 4096");if(e.includes("\\"))throw new a("Path must use forward slashes only");if(t.test(e))throw new a("Path contains invalid characters");if("absolute"===i){if(!e.startsWith("/"))throw new a("Path must start with /")}else if(e.startsWith("/"))throw new a("Relative path must not start with /");if(e.includes("//"))throw new a("Path contains empty segments");let n="/"===e?"/":e.replace(/\/+$/,""),s="absolute"===i?n.slice(1):n;if(""===s)return[];let r=s.split("/");for(let e of r){if(!e)throw new a("Path contains empty segments");if("."===e||".."===e)throw new a("Path contains forbidden segments")}return r}function n(e){let t=i(e,"absolute");return 0===t.length?"/":`/${t.join("/")}`}function s(e){if(!e||0===e.trim().length)throw new a("Filename is required");let t=e.trim();if(t.length>255)throw new a("Filename exceeds maximum length of 255");if(/[<>:"|?*\x00-\x1f]/.test(t))throw new a("Filename contains invalid characters");if("."===t||".."===t)throw new a("Invalid filename");if(t.includes("/")||t.includes("\\"))throw new a("Filename cannot contain path separators");return t}e.s(["ValidationError",0,a,"joinValidatedPath",0,function(e,t){let s=n(e),r=function(e){let t=i(e,"relative");if(0===t.length)throw new a("Relative path is required");return t.join("/")}(t);return"/"===s?`/${r}`:`${s}/${r}`},"sanitizeMetadata",0,function(e){let t={};for(let a of["type","filename","name","path","description","author","year","coverUrl","category","tags","isBroken","uploadId","originalFilename","originalSize","mimeType","chunkIndex","totalChunks"])a in e&&(t[a]="tags"===a?function(e){let t=Array.isArray(e)?e:"string"==typeof e?e.split(","):[],a=new Set,i=[];for(let e of t){if("string"!=typeof e)continue;let t=e.trim().replace(/\s+/g," ");if(!t)continue;let n=t.toLowerCase();a.has(n)||(a.add(n),i.push(t))}return i}(e[a]):e[a]);return t},"validateFileSize",0,function(e){if(e<0)throw new a("File size cannot be negative");if(e>0x80000000)throw new a("File size exceeds maximum of 2GB")},"validateFilename",0,s,"validateFolderName",0,function(e){if(!e||0===e.trim().length)throw new a("Folder name is required");let t=e.trim();if(t.length>255)throw new a("Folder name exceeds maximum length of 255");if(/[<>:"|?*\x00-\x1f/\\]/.test(t))throw new a("Folder name contains invalid characters");if("."===t||".."===t)throw new a("Invalid folder name");return t},"validateMetadata",0,function(e){if(void 0!==e.filename&&s(e.filename),void 0!==e.description&&"string"==typeof e.description&&e.description.length>5e3)throw new a("Description exceeds maximum length of 5000");if(void 0!==e.author&&"string"==typeof e.author&&e.author.length>500)throw new a("Author name exceeds maximum length of 500");if(void 0!==e.year&&""!==e.year){let t="string"==typeof e.year?parseInt(e.year,10):e.year;if(isNaN(t)||t<1900||t>2100)throw new a("Year must be between 1900 and 2100")}if(void 0!==e.coverUrl&&"string"==typeof e.coverUrl&&""!==e.coverUrl){if(e.coverUrl.length>2048)throw new a("Cover URL exceeds maximum length of 2048");try{new URL(e.coverUrl)}catch{throw new a("Invalid cover URL format")}}if(void 0!==e.tags){let t=Array.isArray(e.tags)?e.tags:"string"==typeof e.tags?e.tags.split(","):[];if(t.length>50)throw new a("Too many tags; maximum is 50");for(let e of t){if("string"!=typeof e)throw new a("Tags must be strings");if(e.trim().length>64)throw new a("Tag exceeds maximum length of 64")}}if(void 0!==e.isBroken&&"boolean"!=typeof e.isBroken)throw new a("Broken flag must be boolean")},"validatePath",0,n,"validateSearchQuery",0,function(e){if(!e)return"";if(e.length>500)throw new a("Search query too long");return e.trim()}])},58717,e=>{"use strict";var t=e.i(41750);function a(e,t){let a={};for(let e of t)a[e.chunk_index]=e.message_id;return{uploadId:e.upload_id,filename:e.filename,path:e.path,mimeType:e.mime_type,originalSize:e.original_size,totalChunks:e.total_chunks,...null!==e.chunk_size?{chunkSize:e.chunk_size}:{},chunkMessageIds:a,status:e.status,createdAt:e.created_at,updatedAt:e.updated_at}}function i(e){return(0,t.getStateDb)().prepare(`
    SELECT chunk_index, message_id
    FROM chunk_session_messages
    WHERE upload_id = ?
    ORDER BY chunk_index ASC
  `).all(e)}function n(e){return 0===e.length?0:Math.max(...e.map(e=>e.chunk_index))+1}function s(e){let n=(0,t.getStateDb)().prepare(`
    SELECT upload_id, filename, path, mime_type, original_size, total_chunks, chunk_size, status, created_at, updated_at
    FROM chunk_sessions
    WHERE upload_id = ?
  `).get(e);return n?a(n,i(e)):null}function r(e){let t=i(e.uploadId);return Math.max(e.totalChunks,n(t))}function o(e,t){return(void 0===t.filename||e.filename===t.filename)&&(void 0===t.path||e.path===t.path)&&(void 0===t.originalSize||e.originalSize===t.originalSize)&&(void 0===t.chunkSize||void 0===e.chunkSize||e.chunkSize===t.chunkSize)&&(void 0===t.totalChunks||r(e)===t.totalChunks)&&!0}function l(e){return i(e).map(e=>e.message_id)}e.s(["deleteSession",0,function(e){let a=(0,t.getStateDb)();a.transaction(e=>{a.prepare("DELETE FROM chunk_session_messages WHERE upload_id = ?").run(e),a.prepare("DELETE FROM chunk_sessions WHERE upload_id = ?").run(e)})(e)},"findLatestCompletedSessionChunkIds",0,function(e,a,i){let n=(0,t.getStateDb)().prepare(`
    SELECT upload_id
    FROM chunk_sessions
    WHERE filename = ? AND path = ? AND original_size = ? AND status = 'completed'
    ORDER BY updated_at DESC
    LIMIT 1
  `).get(e,a,i);if(!n)return null;let s=l(n.upload_id);return s.length>0?s:null},"findLatestResumableSession",0,function(e){for(let n of(0,t.getStateDb)().prepare(`
    SELECT upload_id, filename, path, mime_type, original_size, total_chunks, chunk_size, status, created_at, updated_at
    FROM chunk_sessions
    WHERE filename = ?
      AND path = ?
      AND original_size = ?
      AND status = 'uploading'
    ORDER BY updated_at DESC
    LIMIT 10
  `).all(e.filename,e.path,e.originalSize)){let t=a(n,i(n.upload_id));if(o(t,e))return t}return null},"getAllSessionChunkIds",0,l,"getCompletedChunkIds",0,function(e){let t=i(e.uploadId),a=Math.max(e.totalChunks,n(t)),s={};for(let e of t)s[e.chunk_index]=e.message_id;let r=[];for(let e=0;e<a;e++){let t=s[e];if(void 0===t)return null;r.push(t)}return r},"getSession",0,s,"getSessionExpectedTotalChunks",0,r,"isSessionCompatible",0,o,"markSessionCanceled",0,function(e){(0,t.getStateDb)().prepare(`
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
  `).run(a)},"recordChunk",0,function(e,a,i){let n=(0,t.getStateDb)();return n.transaction((e,t,a)=>n.prepare("SELECT 1 FROM chunk_sessions WHERE upload_id = ?").get(e)?(n.prepare(`
      INSERT OR REPLACE INTO chunk_session_messages (upload_id, chunk_index, message_id)
      VALUES (?, ?, ?)
    `).run(e,t,a),n.prepare("UPDATE chunk_sessions SET updated_at = ? WHERE upload_id = ?").run(Date.now(),e),s(e)):null)(e,a,i)},"updateSessionTotalChunks",0,function(e,a){(0,t.getStateDb)().prepare(`
    UPDATE chunk_sessions
    SET total_chunks = ?, updated_at = ?
    WHERE upload_id = ?
  `).run(a,Date.now(),e)},"upsertSession",0,function(e){let a=(0,t.getStateDb)(),i=a.prepare(`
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
  `),n=a.prepare(`
    INSERT OR REPLACE INTO chunk_session_messages (upload_id, chunk_index, message_id)
    VALUES (?, ?, ?)
  `);a.transaction(e=>{let t=Date.now();for(let[a,s]of(i.run({...e,chunkSize:e.chunkSize??null,updatedAt:t}),Object.entries(e.chunkMessageIds)))n.run(e.uploadId,Number(a),s)})(e)}])},62086,e=>{"use strict";var t=e.i(41750);let a=["botToken","notifyChatId","botReceiverEnabled"];function i(){let e=(0,t.getStateDb)().prepare("SELECT key, value_json FROM app_settings").all(),a={};for(let t of e)a[t.key]=JSON.parse(t.value_json);return a}e.s(["getBotToken",0,function(){return i().botToken||process.env.TELEGRAM_BOT_TOKEN},"getNotifyChatId",0,function(){return i().notifyChatId||process.env.TELEGRAM_BOT_NOTIFY_CHAT_ID},"isBotReceiverEnabled",0,function(){let e=i();return"boolean"==typeof e.botReceiverEnabled?e.botReceiverEnabled:"false"!==process.env.TELEGRAM_BOT_RECEIVER},"readSettings",0,i,"writeSettings",0,function(e){let i=(0,t.getStateDb)(),n=i.prepare("DELETE FROM app_settings WHERE key = ?"),s=i.prepare(`
    INSERT OR REPLACE INTO app_settings (key, value_json, updated_at)
    VALUES (?, ?, ?)
  `);i.transaction(e=>{let t=Date.now();for(let i of a){let a=e[i];void 0===a?n.run(i):s.run(i,JSON.stringify(a),t)}})(e)}])},59220,e=>{"use strict";var t=e.i(22734),a=e.i(14747);let i=a.default.join(process.cwd(),"data"),n=a.default.join(i,"upload-errors.log");e.s(["logUploadEvent",0,function(e,a,s){try{t.default.existsSync(i)||t.default.mkdirSync(i,{recursive:!0});let r=JSON.stringify({ts:new Date().toISOString(),level:e,message:a,...s?{meta:s}:{}});t.default.appendFileSync(n,`${r}
`,"utf-8")}catch{}}])},42509,e=>{"use strict";var t=e.i(38068),a=e.i(85140),i=e.i(59220),n=e.i(62086);async function s(e){let a=(0,n.getBotToken)(),s=(0,n.getNotifyChatId)();if(a&&s)try{let a=await (0,t.getTelegramClient)();await a.sendMessage(s,{message:e}),(0,i.logUploadEvent)("info","Bot notification sent",{chatId:s})}catch(e){(0,i.logUploadEvent)("warn","Bot notification failed",{message:e instanceof Error?e.message:String(e)})}}async function r(e,t,i){let n=(0,a.getActiveGroupId)();await s(`Новый файл: ${e}
Папка: ${t}
Источник: ${i}
Группа: ${n}`)}e.s(["notifyUploadCreated",0,r])},68940,e=>{"use strict";var t=e.i(70422);function a(e){let a=Number((0,t.getDb)().prepare(`
    SELECT COALESCE(SUM(size), 0) AS usage
    FROM items
    WHERE group_id = ?
      AND type = 'file'
      AND deleted_at IS NULL
  `).get(e).usage??0),i=Math.max(0,0x10000000000-a),n=Math.max(0,i-0x500000000);return{usageBytes:a,limitBytes:0x10000000000,reserveBytes:0x500000000,remainingBytes:i,uploadAllowedBytes:n,isNearLimit:i<=0x500000000,isUploadBlocked:n<=0}}e.s(["assertGroupCanAcceptUpload",0,function(e,t){let i=a(e);if(i.isUploadBlocked||t>i.uploadAllowedBytes){let e=Error("Group storage limit is reached. Select another group for upload.");throw e.code="GROUP_STORAGE_LIMIT",e.usage=i,e}},"getGroupUsage",0,a])},70876,e=>{"use strict";function t(e){let t=Number(e?.seconds);if(Number.isFinite(t)&&t>0)return Math.ceil(t);let a=`${String(e?.errorMessage??"")} ${String(e?.message??"")} ${String(e??"")}`,i=/FLOOD(?:_PREMIUM)?_WAIT_?(\d+)?/i.exec(a);if(i){let e=Number(i[1]);return Number.isFinite(e)&&e>0?e:60}let n=/\bwait\s+of\s+(\d+)\s+seconds?\s+is\s+required\b/i.exec(a)??/\bwait\s+(\d+)\s+seconds?\b/i.exec(a)??/\bretry\s+after\s+(\d+)\s+seconds?\b/i.exec(a);if(!n)return null;let s=Number(n[1]);return Number.isFinite(s)&&s>0?s:null}e.s(["getFloodWaitMs",0,function(e){let a=t(e);return null===a?null:1e3*a},"getFloodWaitSeconds",0,t])},97464,e=>{"use strict";var t=e.i(22734),a=e.i(14747);let i=(0,e.i(50377).createLogger)("RateLimiter"),n=a.default.join(process.cwd(),"data"),s=a.default.join(n,"rate-limiter-state.json");class r{state;capacity;constructor(){this.capacity=20,this.state=this.loadState()}loadState(){try{if(t.default.existsSync(s)){let e=t.default.readFileSync(s,"utf-8"),a=JSON.parse(e),i=Date.now(),n=(i-a.lastRefill)/1e3*a.refillRate;return a.tokens=Math.min(this.capacity,a.tokens+n),a.lastRefill=i,a}}catch(e){i.warn("Failed to load state",{message:e instanceof Error?e.message:String(e)})}return{tokens:this.capacity,lastRefill:Date.now(),refillRate:.5,backoffUntil:0}}saveState(){try{t.default.existsSync(n)||t.default.mkdirSync(n,{recursive:!0});let e=s+".tmp";t.default.writeFileSync(e,JSON.stringify(this.state,null,2),"utf-8"),t.default.renameSync(e,s)}catch(e){i.error("Failed to save state",{message:e instanceof Error?e.message:String(e)})}}refillTokens(){let e=Date.now(),t=(e-this.state.lastRefill)/1e3;this.state.backoffUntil>0&&e>=this.state.backoffUntil&&(this.state.refillRate=.5,this.state.backoffUntil=0,i.info("Backoff ended, restored normal rate"));let a=t*this.state.refillRate;this.state.tokens=Math.min(this.capacity,this.state.tokens+a),this.state.lastRefill=e}calculateCost(e,t={}){let a=1+Math.floor(e/10),i=t.maxCost;return void 0!==i&&Number.isFinite(i)&&i>0?Math.max(1,Math.min(a,Math.floor(i))):a}async waitForToken(e,t={}){let a=this.calculateCost(e,t);for(;;){if(this.refillTokens(),this.state.tokens>=a){this.state.tokens-=a,this.saveState();return}let t=(a-this.state.tokens)/this.state.refillRate*1e3;i.info(`Waiting ${Math.ceil(t/1e3)}s for tokens`,{cost:a,fileSizeMB:e.toFixed(1)}),await new Promise(e=>setTimeout(e,Math.min(t,5e3)))}}applyBackoff(e){let t=Date.now();this.state.refillRate=Math.max(.1,.5*this.state.refillRate),this.state.backoffUntil=t+1e3*e,i.info("Applied backoff",{rate:this.state.refillRate.toFixed(3),waitSeconds:e}),this.saveState()}getStatus(){return this.refillTokens(),{tokens:Math.floor(10*this.state.tokens)/10,capacity:this.capacity,refillRate:this.state.refillRate,inBackoff:this.state.backoffUntil>Date.now()}}reset(){this.state={tokens:this.capacity,lastRefill:Date.now(),refillRate:.5,backoffUntil:0},this.saveState()}}let o=null;e.s(["getRateLimiter",0,function(){return o||(o=new r),o}])},81378,e=>{"use strict";let t=new Map;function a(){let e=Date.now()-216e5;for(let[a,i]of t.entries())i<e&&t.delete(a)}e.s(["isUploadCancellationRequested",0,function(e){return a(),t.has(e)},"requestUploadCancellation",0,function(e){a(),t.set(e,Date.now())}])}];

//# sourceMappingURL=src_lib_0wdv_re._.js.map