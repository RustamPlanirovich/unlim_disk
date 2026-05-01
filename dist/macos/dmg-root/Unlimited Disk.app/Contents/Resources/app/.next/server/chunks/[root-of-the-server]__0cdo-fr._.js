module.exports=[18622,(e,t,r)=>{t.exports=e.x("next/dist/compiled/next-server/app-page-turbo.runtime.prod.js",()=>require("next/dist/compiled/next-server/app-page-turbo.runtime.prod.js"))},32319,(e,t,r)=>{t.exports=e.x("next/dist/server/app-render/work-unit-async-storage.external.js",()=>require("next/dist/server/app-render/work-unit-async-storage.external.js"))},56704,(e,t,r)=>{t.exports=e.x("next/dist/server/app-render/work-async-storage.external.js",()=>require("next/dist/server/app-render/work-async-storage.external.js"))},24725,(e,t,r)=>{t.exports=e.x("next/dist/server/app-render/after-task-async-storage.external.js",()=>require("next/dist/server/app-render/after-task-async-storage.external.js"))},70406,(e,t,r)=>{t.exports=e.x("next/dist/compiled/@opentelemetry/api",()=>require("next/dist/compiled/@opentelemetry/api"))},14747,(e,t,r)=>{t.exports=e.x("path",()=>require("path"))},93695,(e,t,r)=>{t.exports=e.x("next/dist/shared/lib/no-fallback-error.external.js",()=>require("next/dist/shared/lib/no-fallback-error.external.js"))},22734,(e,t,r)=>{t.exports=e.x("fs",()=>require("fs"))},85148,(e,t,r)=>{t.exports=e.x("better-sqlite3-90e2652d1716b047",()=>require("better-sqlite3-90e2652d1716b047"))},41750,e=>{"use strict";var t=e.i(22734),r=e.i(14747),a=e.i(85148);let i=r.default.join(process.cwd(),"data"),n=r.default.join(i,"app-state.db"),s=r.default.join(i,"settings.json"),o=r.default.join(i,"groups.json"),d=r.default.join(i,"share-tokens.json"),u=r.default.join(i,"chunk-sessions.json"),E=r.default.join(i,"upload-queue.json"),p="settings-json-import-v1",T="groups-json-import-v1",l="share-tokens-json-import-v1",_="chunk-sessions-json-import-v1",N="upload-queue-json-import-v1",c="upload-queue-startup-recovery-v1",L=null;function m(e){try{if(!t.default.existsSync(e))return null;return JSON.parse(t.default.readFileSync(e,"utf-8"))}catch{return null}}function I(e,t,r,a){e.prepare(`PRAGMA table_info(${t})`).all().some(e=>e.name===r)||e.exec(`ALTER TABLE ${t} ADD COLUMN ${r} ${a}`)}function R(e,t){return!!e.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get(t)}function g(e,t){e.prepare(`
    INSERT OR REPLACE INTO schema_migrations (name, applied_at)
    VALUES (?, ?)
  `).run(t,Date.now())}e.s(["getStateDb",0,function(){var e,r;return L?L:(t.default.existsSync(i)||t.default.mkdirSync(i,{recursive:!0}),(L=new a.default(n)).pragma("journal_mode = WAL"),L.pragma("foreign_keys = ON"),L.pragma("busy_timeout = 5000"),(e=L).exec(`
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
  `),I(e,"share_tokens","target_type","TEXT NOT NULL DEFAULT 'folder'"),I(e,"share_tokens","file_id","INTEGER"),I(e,"chunk_sessions","chunk_size","INTEGER"),!function(e){if(R(e,p))return;if(e.prepare("SELECT COUNT(*) AS count FROM app_settings").get().count>0)return g(e,p);let t=m(s);if(!t)return;let r=["botToken","notifyChatId","botReceiverEnabled"],a=e.prepare(`
    INSERT OR REPLACE INTO app_settings (key, value_json, updated_at)
    VALUES (?, ?, ?)
  `),i=Date.now();e.transaction(()=>{for(let e of r){let r=t[e];void 0!==r&&a.run(e,JSON.stringify(r),i)}g(e,p)})()}(r=L),function(e){if(R(e,T))return;if(e.prepare("SELECT COUNT(*) AS count FROM groups").get().count>0)return g(e,T);let t=m(o);if(!t?.groups?.length)return;let r=e.prepare(`
    INSERT OR REPLACE INTO groups (id, name, role, created_at, updated_at)
    VALUES (@id, @name, @role, @createdAt, @updatedAt)
  `),a=Date.now();e.transaction(()=>{for(let e of t.groups)r.run({id:e.id,name:e.name,role:e.role,createdAt:a,updatedAt:a});g(e,T)})()}(r),function(e){if(R(e,l))return;if(e.prepare("SELECT COUNT(*) AS count FROM share_tokens").get().count>0)return g(e,l);let t=m(d);if(!t?.length)return;let r=e.prepare(`
    INSERT OR REPLACE INTO share_tokens (token, target_type, folder_path, file_id, group_id, expires_at, created_at, revoked_at)
    VALUES (@token, @targetType, @folderPath, @fileId, @groupId, @expiresAt, @createdAt, NULL)
  `);e.transaction(()=>{for(let e of t)r.run({...e,targetType:e.targetType??"folder",fileId:e.fileId??null});g(e,l)})()}(r),function(e){if(R(e,_))return;let t=e.prepare("SELECT COUNT(*) AS count FROM chunk_sessions").get(),r=e.prepare("SELECT COUNT(*) AS count FROM chunk_session_messages").get();if(t.count>0||r.count>0)return g(e,_);let a=m(u);if(!a||0===Object.keys(a).length)return;let i=e.prepare(`
    INSERT OR REPLACE INTO chunk_sessions (
      upload_id, filename, path, mime_type, original_size, total_chunks, chunk_size, status, created_at, updated_at
    ) VALUES (
      @uploadId, @filename, @path, @mimeType, @originalSize, @totalChunks, @chunkSize, @status, @createdAt, @updatedAt
    )
  `),n=e.prepare(`
    INSERT OR REPLACE INTO chunk_session_messages (upload_id, chunk_index, message_id)
    VALUES (?, ?, ?)
  `);e.transaction(()=>{for(let e of Object.values(a))for(let[t,r]of(i.run({...e,chunkSize:e.chunkSize??null}),Object.entries(e.chunkMessageIds)))n.run(e.uploadId,Number(t),r);g(e,_)})()}(r),function(e){if(R(e,N))return;if(e.prepare("SELECT COUNT(*) AS count FROM upload_queue").get().count>0)return g(e,N);let t=m(E);if(!t?.length)return;let r=e.prepare(`
    INSERT OR REPLACE INTO upload_queue (
      id, filename, path, size, mime_type, priority, status, retry_count, error_message,
      chunk_index, total_chunks, upload_id, batch_id, created_at, started_at, completed_at, updated_at
    ) VALUES (
      @id, @filename, @path, @size, @mimeType, @priority, @status, @retryCount, @errorMessage,
      @chunkIndex, @totalChunks, @uploadId, @batchId, @createdAt, @startedAt, @completedAt, @updatedAt
    )
  `);e.transaction(()=>{for(let e of t)r.run({...e,updatedAt:e.completedAt??e.startedAt??e.createdAt});g(e,N)})()}(r),R(r,c)||r.transaction(()=>{r.prepare(`
      UPDATE upload_queue
      SET status = 'pending', updated_at = ?, started_at = NULL
      WHERE status IN ('processing', 'deferred')
    `).run(Date.now()),g(r,c)})(),L)}])},85140,e=>{"use strict";var t=e.i(41750);function r(){let e=(0,t.getStateDb)().prepare(`
    SELECT id, name, role
    FROM groups
    ORDER BY CASE WHEN role = 'active' THEN 0 ELSE 1 END, name ASC, id ASC
  `).all();if(0===e.length){let e;return{groups:(e=process.env.TELEGRAM_GROUP_ID)?[{id:e,name:"Default",role:"active"}]:[]}}return{groups:e}}e.s(["getActiveGroupId",0,function(){let{groups:e}=r(),t=e.find(e=>"active"===e.role);if(!t)throw Error("No active group configured");return t.id},"loadGroups",0,r,"saveGroups",0,function(e){let r=(0,t.getStateDb)(),a=r.prepare("DELETE FROM groups"),i=r.prepare(`
    INSERT INTO groups (id, name, role, created_at, updated_at)
    VALUES (@id, @name, @role, @createdAt, @updatedAt)
  `);r.transaction(e=>{a.run();let t=Date.now();for(let r of e.groups)i.run({id:r.id,name:r.name,role:r.role,createdAt:t,updatedAt:t})})(e)}])},54799,(e,t,r)=>{t.exports=e.x("crypto",()=>require("crypto"))},70422,e=>{"use strict";let t;var r,a=e.i(22734),i=e.i(14747),n=e.i(85148);let s=i.default.join(process.cwd(),"data"),o=i.default.join(s,"disk.db"),d=null;function u(){return d||(a.default.existsSync(s)||a.default.mkdirSync(s,{recursive:!0}),(d=new n.default(o)).pragma("journal_mode = WAL"),d.pragma("foreign_keys = ON"),d.pragma("busy_timeout = 5000"),function(e){let t=e.pragma("user_version",{simple:!0})??0,r=E.slice(t);if(0!==r.length)for(let a=0;a<r.length;a++){let i=t+a+1,n=r[a];n&&e.transaction(()=>{e.exec(n.up),e.pragma(`user_version = ${i}`)})()}}(d)),d}let E=[{description:"initial schema",up:`
      CREATE TABLE IF NOT EXISTS items (
        id INTEGER PRIMARY KEY,
        group_id TEXT NOT NULL,
        type TEXT NOT NULL,
        name TEXT NOT NULL,
        path TEXT NOT NULL,
        size INTEGER,
        mime_type TEXT,
        date INTEGER,
        description TEXT,
        author TEXT,
        year TEXT,
        cover_url TEXT,
        category TEXT,
        is_chunked INTEGER DEFAULT 0,
        chunk_ids TEXT,
        source_group_id TEXT,
        source_message_id INTEGER
      );

      CREATE INDEX IF NOT EXISTS idx_items_group_path ON items(group_id, path);
      CREATE INDEX IF NOT EXISTS idx_items_group_id   ON items(group_id, id);
      CREATE INDEX IF NOT EXISTS idx_items_source_key ON items(group_id, source_group_id, source_message_id);

      CREATE TABLE IF NOT EXISTS disk_meta (
        group_id TEXT PRIMARY KEY,
        index_message_id INTEGER,
        updated_at INTEGER
      );
    `},{description:"add soft-delete column",up:"ALTER TABLE items ADD COLUMN deleted_at INTEGER DEFAULT NULL"},{description:"add favorites table",up:`
      CREATE TABLE IF NOT EXISTS favorites (
        group_id TEXT NOT NULL,
        item_id  INTEGER NOT NULL,
        added_at INTEGER NOT NULL,
        PRIMARY KEY (group_id, item_id)
      );
    `}];function p(e,t){let r=u(),a=r.prepare(`
    INSERT OR REPLACE INTO items (
      id, group_id, type, name, path, size, mime_type, date,
      description, author, year, cover_url, category, is_chunked, chunk_ids,
      source_group_id, source_message_id
    ) VALUES (
      @id, @groupId, @type, @name, @path, @size, @mimeType, @date,
      @description, @author, @year, @coverUrl, @category, @isChunked, @chunkIds,
      @source_group_id, @source_message_id
    )
  `);r.transaction(t=>{for(let r of t)a.run(T(e,r))})(t)}function T(e,t){return"folder"===t.type?{id:t.id,groupId:e,type:t.type,name:t.name,path:t.path,size:null,mimeType:null,date:t.date,description:null,author:null,year:null,coverUrl:null,category:null,isChunked:0,chunkIds:null,source_group_id:null,source_message_id:null}:{id:t.id,groupId:e,type:t.type,name:t.filename,path:t.path,size:t.size,mimeType:t.mimeType,date:t.date,description:t.description??null,author:t.author??null,year:t.year??null,coverUrl:t.coverUrl??null,category:t.category??null,isChunked:+!!t.isChunked,chunkIds:t.chunkIds?JSON.stringify(t.chunkIds):null,source_group_id:t.sourceGroupId??null,source_message_id:t.sourceMessageId??null}}function l(e){return"folder"===e.type?{id:e.id,type:"folder",name:e.name,path:e.path,date:e.date}:{id:e.id,type:"file",filename:e.name,size:e.size??0,mimeType:e.mime_type??"application/octet-stream",date:e.date,path:e.path,description:e.description??void 0,author:e.author??void 0,year:e.year??void 0,coverUrl:e.cover_url??void 0,category:e.category??void 0,isChunked:!!e.is_chunked,chunkIds:e.chunk_ids?JSON.parse(e.chunk_ids):void 0,sourceGroupId:e.source_group_id??void 0,sourceMessageId:e.source_message_id??void 0}}(t=new Set((r=u()).prepare("PRAGMA table_info(items)").all().map(e=>e.name))).has("source_group_id")||r.prepare("ALTER TABLE items ADD COLUMN source_group_id TEXT").run(),t.has("source_message_id")||r.prepare("ALTER TABLE items ADD COLUMN source_message_id INTEGER").run(),e.s(["addFavorite",0,function(e,t){u().prepare("INSERT OR IGNORE INTO favorites (group_id, item_id, added_at) VALUES (?, ?, ?)").run(e,t,Date.now())},"addFolderRecord",0,function(e,t){p(e,[t])},"closeDb",0,function(){d&&(d.close(),d=null)},"deleteItems",0,function(e,t){if(0===t.length)return;let r=u(),a=t.map(()=>"?").join(", ");r.transaction(()=>{for(let i of(r.prepare(`DELETE FROM items WHERE group_id = ? AND id IN (${a})`).run(e,...t),r.prepare("SELECT id, chunk_ids FROM items WHERE group_id = ? AND is_chunked = 1 AND deleted_at IS NULL").all(e)))i.chunk_ids&&JSON.parse(i.chunk_ids).some(e=>t.includes(e))&&r.prepare("DELETE FROM items WHERE group_id = ? AND id = ?").run(e,i.id)})()},"diskIndexToRows",0,function(e,t){let r=[];for(let e of Object.values(t.items))for(let t of e)r.push(t);return r},"getDb",0,function(){return u()},"getDiskDbPath",0,function(){return o},"getDiskMeta",0,function(e){let t=u().prepare("SELECT index_message_id FROM disk_meta WHERE group_id = ?").get(e);return t?{indexMessageId:t.index_message_id}:null},"getFavoriteIds",0,function(e){return u().prepare("SELECT item_id FROM favorites WHERE group_id = ? ORDER BY added_at DESC").all(e).map(e=>e.item_id)},"getFavoriteItems",0,function(e){return u().prepare(`
    SELECT i.* FROM items i
    INNER JOIN favorites f ON f.group_id = i.group_id AND f.item_id = i.id
    WHERE i.group_id = ? AND i.deleted_at IS NULL
    ORDER BY f.added_at DESC
  `).all(e)},"getItemById",0,function(e,t){let r=u().prepare("SELECT * FROM items WHERE group_id = ? AND id = ? AND deleted_at IS NULL").get(e,t);return r?l(r):null},"getItemsByIds",0,function(e,t){if(0===t.length)return[];let r=u(),a=t.map(()=>"?").join(", ");return r.prepare(`SELECT id, type, name, path FROM items WHERE group_id = ? AND id IN (${a}) AND deleted_at IS NULL`).all(e,...t)},"getLiveChildCount",0,function(e,t){let r=u(),a=t.endsWith("/")?`${t}%`:`${t}/%`;return r.prepare("SELECT COUNT(*) AS count FROM items WHERE group_id = ? AND deleted_at IS NULL AND (path = ? OR path LIKE ?)").get(e,t,a).count},"getLiveChildIds",0,function(e,t){let r=u(),a=t.endsWith("/")?`${t}%`:`${t}/%`;return r.prepare("SELECT id FROM items WHERE group_id = ? AND deleted_at IS NULL AND (path = ? OR path LIKE ?)").all(e,t,a).map(e=>e.id)},"getTrashedItems",0,function(e){return u().prepare("SELECT * FROM items WHERE group_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC").all(e)},"isDiskDbEmpty",0,function(){return 0===u().prepare("SELECT COUNT(*) AS count FROM items").get().count},"moveItems",0,function(e,t,r,a){if(0===t.length)return;let i=u();i.transaction(()=>{for(let n of t)i.prepare("UPDATE items SET path = ?, name = ? WHERE group_id = ? AND id = ?").run(r,a,e,n)})()},"purgeExpiredItems",0,function(e){let t=u(),r=Date.now()-2592e6,a=t.prepare("SELECT id FROM items WHERE group_id = ? AND deleted_at IS NOT NULL AND deleted_at < ?").all(e,r).map(e=>e.id);if(a.length>0){let r=a.map(()=>"?").join(", ");t.prepare(`DELETE FROM items WHERE group_id = ? AND id IN (${r})`).run(e,...a)}return a},"purgeItemsByIds",0,function(e,t){if(0===t.length)return;let r=u(),a=t.map(()=>"?").join(", ");r.prepare(`DELETE FROM items WHERE group_id = ? AND id IN (${a})`).run(e,...t)},"removeFavorite",0,function(e,t){u().prepare("DELETE FROM favorites WHERE group_id = ? AND item_id = ?").run(e,t)},"renameItem",0,function(e,t,r){u().prepare("UPDATE items SET name = ? WHERE group_id = ? AND id = ?").run(r,e,t)},"replaceGroupItems",0,function(e,t){let r=u(),a=r.prepare("DELETE FROM items WHERE group_id = ?"),i=r.prepare(`
    INSERT OR REPLACE INTO items (
      id, group_id, type, name, path, size, mime_type, date,
      description, author, year, cover_url, category, is_chunked, chunk_ids,
      source_group_id, source_message_id
    ) VALUES (
      @id, @groupId, @type, @name, @path, @size, @mimeType, @date,
      @description, @author, @year, @coverUrl, @category, @isChunked, @chunkIds,
      @source_group_id, @source_message_id
    )
  `);r.transaction(t=>{for(let r of(a.run(e),t))i.run(T(e,r))})(t)},"restoreItemsDb",0,function(e,t){if(0===t.length)return;let r=u(),a=t.map(()=>"?").join(", ");r.prepare(`UPDATE items SET deleted_at = NULL WHERE group_id = ? AND id IN (${a})`).run(e,...t)},"rowsToDiskIndex",0,function(e,t,r=0){let a={"/":[]};for(let e of t){if(null!=e.deleted_at)continue;let t=l(e);a[t.path]||(a[t.path]=[]);let r=a[t.path];r&&r.push(t)}return{version:1,updatedAt:Date.now(),indexMessageId:r,items:a}},"setDiskMeta",0,function(e,t){u().prepare(`
    INSERT OR REPLACE INTO disk_meta (group_id, index_message_id, updated_at)
    VALUES (?, ?, ?)
  `).run(e,t,Date.now())},"softDeleteItems",0,function(e,t,r){if(0===t.length)return;let a=u(),i=t.map(()=>"?").join(", ");a.prepare(`UPDATE items SET deleted_at = ? WHERE group_id = ? AND id IN (${i})`).run(r,e,...t)},"upsertItems",0,p])}];

//# sourceMappingURL=%5Broot-of-the-server%5D__0cdo-fr._.js.map