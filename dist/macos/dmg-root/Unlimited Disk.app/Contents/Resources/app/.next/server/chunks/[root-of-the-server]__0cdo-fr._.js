module.exports=[18622,(e,t,r)=>{t.exports=e.x("next/dist/compiled/next-server/app-page-turbo.runtime.prod.js",()=>require("next/dist/compiled/next-server/app-page-turbo.runtime.prod.js"))},32319,(e,t,r)=>{t.exports=e.x("next/dist/server/app-render/work-unit-async-storage.external.js",()=>require("next/dist/server/app-render/work-unit-async-storage.external.js"))},56704,(e,t,r)=>{t.exports=e.x("next/dist/server/app-render/work-async-storage.external.js",()=>require("next/dist/server/app-render/work-async-storage.external.js"))},24725,(e,t,r)=>{t.exports=e.x("next/dist/server/app-render/after-task-async-storage.external.js",()=>require("next/dist/server/app-render/after-task-async-storage.external.js"))},70406,(e,t,r)=>{t.exports=e.x("next/dist/compiled/@opentelemetry/api",()=>require("next/dist/compiled/@opentelemetry/api"))},14747,(e,t,r)=>{t.exports=e.x("path",()=>require("path"))},93695,(e,t,r)=>{t.exports=e.x("next/dist/shared/lib/no-fallback-error.external.js",()=>require("next/dist/shared/lib/no-fallback-error.external.js"))},22734,(e,t,r)=>{t.exports=e.x("fs",()=>require("fs"))},85148,(e,t,r)=>{t.exports=e.x("better-sqlite3-90e2652d1716b047",()=>require("better-sqlite3-90e2652d1716b047"))},41750,e=>{"use strict";var t=e.i(22734),r=e.i(14747),i=e.i(85148);let a=r.default.join(process.cwd(),"data"),s=r.default.join(a,"app-state.db"),n=r.default.join(a,"settings.json"),o=r.default.join(a,"groups.json"),u=r.default.join(a,"share-tokens.json"),d=r.default.join(a,"chunk-sessions.json"),E=r.default.join(a,"upload-queue.json"),p="settings-json-import-v1",T="groups-json-import-v1",l="share-tokens-json-import-v1",_="chunk-sessions-json-import-v1",N="upload-queue-json-import-v1",c="upload-queue-startup-recovery-v1",L=null;function m(e){try{if(!t.default.existsSync(e))return null;return JSON.parse(t.default.readFileSync(e,"utf-8"))}catch{return null}}function g(e,t,r,i){e.prepare(`PRAGMA table_info(${t})`).all().some(e=>e.name===r)||e.exec(`ALTER TABLE ${t} ADD COLUMN ${r} ${i}`)}function f(e,t){return!!e.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get(t)}function I(e,t){e.prepare(`
    INSERT OR REPLACE INTO schema_migrations (name, applied_at)
    VALUES (?, ?)
  `).run(t,Date.now())}e.s(["getStateDb",0,function(){var e,r;return L?L:(t.default.existsSync(a)||t.default.mkdirSync(a,{recursive:!0}),(L=new i.default(s)).pragma("journal_mode = WAL"),L.pragma("foreign_keys = ON"),L.pragma("busy_timeout = 5000"),(e=L).exec(`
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
  `),g(e,"share_tokens","target_type","TEXT NOT NULL DEFAULT 'folder'"),g(e,"share_tokens","file_id","INTEGER"),g(e,"chunk_sessions","chunk_size","INTEGER"),!function(e){if(f(e,p))return;if(e.prepare("SELECT COUNT(*) AS count FROM app_settings").get().count>0)return I(e,p);let t=m(n);if(!t)return;let r=["botToken","notifyChatId","botReceiverEnabled"],i=e.prepare(`
    INSERT OR REPLACE INTO app_settings (key, value_json, updated_at)
    VALUES (?, ?, ?)
  `),a=Date.now();e.transaction(()=>{for(let e of r){let r=t[e];void 0!==r&&i.run(e,JSON.stringify(r),a)}I(e,p)})()}(r=L),function(e){if(f(e,T))return;if(e.prepare("SELECT COUNT(*) AS count FROM groups").get().count>0)return I(e,T);let t=m(o);if(!t?.groups?.length)return;let r=e.prepare(`
    INSERT OR REPLACE INTO groups (id, name, role, created_at, updated_at)
    VALUES (@id, @name, @role, @createdAt, @updatedAt)
  `),i=Date.now();e.transaction(()=>{for(let e of t.groups)r.run({id:e.id,name:e.name,role:e.role,createdAt:i,updatedAt:i});I(e,T)})()}(r),function(e){if(f(e,l))return;if(e.prepare("SELECT COUNT(*) AS count FROM share_tokens").get().count>0)return I(e,l);let t=m(u);if(!t?.length)return;let r=e.prepare(`
    INSERT OR REPLACE INTO share_tokens (token, target_type, folder_path, file_id, group_id, expires_at, created_at, revoked_at)
    VALUES (@token, @targetType, @folderPath, @fileId, @groupId, @expiresAt, @createdAt, NULL)
  `);e.transaction(()=>{for(let e of t)r.run({...e,targetType:e.targetType??"folder",fileId:e.fileId??null});I(e,l)})()}(r),function(e){if(f(e,_))return;let t=e.prepare("SELECT COUNT(*) AS count FROM chunk_sessions").get(),r=e.prepare("SELECT COUNT(*) AS count FROM chunk_session_messages").get();if(t.count>0||r.count>0)return I(e,_);let i=m(d);if(!i||0===Object.keys(i).length)return;let a=e.prepare(`
    INSERT OR REPLACE INTO chunk_sessions (
      upload_id, filename, path, mime_type, original_size, total_chunks, chunk_size, status, created_at, updated_at
    ) VALUES (
      @uploadId, @filename, @path, @mimeType, @originalSize, @totalChunks, @chunkSize, @status, @createdAt, @updatedAt
    )
  `),s=e.prepare(`
    INSERT OR REPLACE INTO chunk_session_messages (upload_id, chunk_index, message_id)
    VALUES (?, ?, ?)
  `);e.transaction(()=>{for(let e of Object.values(i))for(let[t,r]of(a.run({...e,chunkSize:e.chunkSize??null}),Object.entries(e.chunkMessageIds)))s.run(e.uploadId,Number(t),r);I(e,_)})()}(r),function(e){if(f(e,N))return;if(e.prepare("SELECT COUNT(*) AS count FROM upload_queue").get().count>0)return I(e,N);let t=m(E);if(!t?.length)return;let r=e.prepare(`
    INSERT OR REPLACE INTO upload_queue (
      id, filename, path, size, mime_type, priority, status, retry_count, error_message,
      chunk_index, total_chunks, upload_id, batch_id, created_at, started_at, completed_at, updated_at
    ) VALUES (
      @id, @filename, @path, @size, @mimeType, @priority, @status, @retryCount, @errorMessage,
      @chunkIndex, @totalChunks, @uploadId, @batchId, @createdAt, @startedAt, @completedAt, @updatedAt
    )
  `);e.transaction(()=>{for(let e of t)r.run({...e,updatedAt:e.completedAt??e.startedAt??e.createdAt});I(e,N)})()}(r),f(r,c)||r.transaction(()=>{r.prepare(`
      UPDATE upload_queue
      SET status = 'pending', updated_at = ?, started_at = NULL
      WHERE status IN ('processing', 'deferred')
    `).run(Date.now()),I(r,c)})(),L)}])},85140,e=>{"use strict";var t=e.i(41750);function r(){let e=(0,t.getStateDb)().prepare(`
    SELECT id, name, role
    FROM groups
    ORDER BY CASE WHEN role = 'active' THEN 0 ELSE 1 END, name ASC, id ASC
  `).all();if(0===e.length){let e;return{groups:(e=process.env.TELEGRAM_GROUP_ID)?[{id:e,name:"Default",role:"active"}]:[]}}return{groups:e}}e.s(["getActiveGroupId",0,function(){let{groups:e}=r(),t=e.find(e=>"active"===e.role);if(!t)throw Error("No active group configured");return t.id},"loadGroups",0,r,"saveGroups",0,function(e){let r=(0,t.getStateDb)(),i=r.prepare("DELETE FROM groups"),a=r.prepare(`
    INSERT INTO groups (id, name, role, created_at, updated_at)
    VALUES (@id, @name, @role, @createdAt, @updatedAt)
  `);r.transaction(e=>{i.run();let t=Date.now();for(let r of e.groups)a.run({id:r.id,name:r.name,role:r.role,createdAt:t,updatedAt:t})})(e)}])},54799,(e,t,r)=>{t.exports=e.x("crypto",()=>require("crypto"))},70422,e=>{"use strict";var t,r=e.i(22734),i=e.i(14747),a=e.i(85148);let s=i.default.join(process.cwd(),"data"),n=i.default.join(s,"disk.db"),o=null;function u(){return o||(r.default.existsSync(s)||r.default.mkdirSync(s,{recursive:!0}),(o=new a.default(n)).pragma("journal_mode = WAL"),o.pragma("foreign_keys = ON"),o.pragma("busy_timeout = 5000"),function(e){let t=e.pragma("user_version",{simple:!0})??0,r=d.slice(t);if(0!==r.length)for(let i=0;i<r.length;i++){let a=t+i+1,s=r[i];s&&e.transaction(()=>{"string"==typeof s.up?e.exec(s.up):s.up(e),e.pragma(`user_version = ${a}`)})()}}(o)),o}let d=[{description:"initial schema",up:`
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
    `},{description:"add file tags column",up:e=>{E(e,"items","tags","TEXT"),e.exec("CREATE INDEX IF NOT EXISTS idx_items_group_tags ON items(group_id, tags)")}},{description:"add broken file flag",up:e=>{E(e,"items","is_broken","INTEGER DEFAULT 0"),e.exec("CREATE INDEX IF NOT EXISTS idx_items_group_broken ON items(group_id, is_broken)")}}];function E(e,t,r,i){e.prepare(`PRAGMA table_info(${t})`).all().some(e=>e.name===r)||e.prepare(`ALTER TABLE ${t} ADD COLUMN ${r} ${i}`).run()}function p(e,t){let r=u(),i=r.prepare(`
    INSERT OR REPLACE INTO items (
      id, group_id, type, name, path, size, mime_type, date,
      description, author, year, cover_url, category, is_chunked, chunk_ids,
      source_group_id, source_message_id, tags, is_broken
    ) VALUES (
      @id, @groupId, @type, @name, @path, @size, @mimeType, @date,
      @description, @author, @year, @coverUrl, @category, @isChunked, @chunkIds,
      @source_group_id, @source_message_id, @tags, @isBroken
    )
  `);r.transaction(t=>{for(let r of t)i.run(_(e,r))})(t)}let T=`
  t.type = 'file'
  AND t.deleted_at IS NULL
  AND (
    (t.source_group_id = @sourceGroupId AND t.source_message_id = s.id)
    OR (
      t.path = s.path
      AND t.name = s.name
      AND COALESCE(t.size, 0) = COALESCE(s.size, 0)
      AND COALESCE(t.mime_type, '') = COALESCE(s.mime_type, '')
    )
  )
  AND COALESCE(t.name, '') = COALESCE(s.name, '')
  AND COALESCE(t.path, '') = COALESCE(s.path, '')
  AND COALESCE(t.description, '') = COALESCE(s.description, '')
  AND COALESCE(t.author, '') = COALESCE(s.author, '')
  AND COALESCE(t.year, '') = COALESCE(s.year, '')
  AND COALESCE(t.cover_url, '') = COALESCE(s.cover_url, '')
  AND COALESCE(t.category, '') = COALESCE(s.category, '')
  AND COALESCE(t.tags, '[]') = COALESCE(s.tags, '[]')
  AND COALESCE(t.is_broken, 0) = COALESCE(s.is_broken, 0)
`;function l(e){if(!e||"/"===e)return"/";let t=e.replace(/\/+$/,"");return t.startsWith("/")?t:`/${t}`}function _(e,t){return"folder"===t.type?{id:t.id,groupId:e,type:t.type,name:t.name,path:t.path,size:null,mimeType:null,date:t.date,description:null,author:null,year:null,coverUrl:null,category:null,isChunked:0,chunkIds:null,source_group_id:null,source_message_id:null,tags:null,isBroken:0}:{id:t.id,groupId:e,type:t.type,name:t.filename,path:t.path,size:t.size,mimeType:t.mimeType,date:t.date,description:t.description??null,author:t.author??null,year:t.year??null,coverUrl:t.coverUrl??null,category:t.category??null,isChunked:+!!t.isChunked,chunkIds:t.chunkIds?JSON.stringify(t.chunkIds):null,source_group_id:t.sourceGroupId??null,source_message_id:t.sourceMessageId??null,tags:t.tags?.length?JSON.stringify(t.tags):null,isBroken:+!!t.isBroken}}function N(e){if("folder"===e.type)return{id:e.id,type:"folder",name:e.name,path:e.path,date:e.date};let t={id:e.id,type:"file",filename:e.name,size:e.size??0,mimeType:e.mime_type??"application/octet-stream",date:e.date,path:e.path,description:e.description??void 0,author:e.author??void 0,year:e.year??void 0,coverUrl:e.cover_url??void 0,category:e.category??void 0,isBroken:!!e.is_broken,isChunked:!!e.is_chunked,chunkIds:e.chunk_ids?JSON.parse(e.chunk_ids):void 0,sourceGroupId:e.source_group_id??void 0,sourceMessageId:e.source_message_id??void 0},r=function(e){if("string"!=typeof e||""===e.trim())return;try{let t=JSON.parse(e);if(Array.isArray(t)){let e=t.filter(e=>"string"==typeof e&&""!==e.trim());return e.length?e:void 0}}catch{}let t=e.split(",").map(e=>e.trim()).filter(Boolean);return t.length?t:void 0}(e.tags);return r&&(t.tags=r),t}E(t=u(),"items","source_group_id","TEXT"),E(t,"items","source_message_id","INTEGER"),E(t,"items","tags","TEXT"),E(t,"items","is_broken","INTEGER DEFAULT 0"),t.exec("CREATE INDEX IF NOT EXISTS idx_items_group_tags ON items(group_id, tags)"),t.exec("CREATE INDEX IF NOT EXISTS idx_items_group_broken ON items(group_id, is_broken)"),e.s(["addFavorite",0,function(e,t){u().prepare("INSERT OR IGNORE INTO favorites (group_id, item_id, added_at) VALUES (?, ?, ?)").run(e,t,Date.now())},"addFolderRecord",0,function(e,t){p(e,[t])},"closeDb",0,function(){o&&(o.close(),o=null)},"countLiveFiles",0,function(e){return u().prepare(`
    SELECT COUNT(*) AS count
    FROM items
    WHERE group_id = ? AND type = 'file' AND deleted_at IS NULL
  `).get(e).count},"deleteItems",0,function(e,t){if(0===t.length)return;let r=u(),i=t.map(()=>"?").join(", ");r.transaction(()=>{for(let a of(r.prepare(`DELETE FROM items WHERE group_id = ? AND id IN (${i})`).run(e,...t),r.prepare("SELECT id, chunk_ids FROM items WHERE group_id = ? AND is_chunked = 1 AND deleted_at IS NULL").all(e)))a.chunk_ids&&JSON.parse(a.chunk_ids).some(e=>t.includes(e))&&r.prepare("DELETE FROM items WHERE group_id = ? AND id = ?").run(e,a.id)})()},"diskIndexToRows",0,function(e,t){let r=[];for(let e of Object.values(t.items))for(let t of e)r.push(t);return r},"findBackupTargetItem",0,function(e,t,r){let i=u().prepare(`
    SELECT *
    FROM items
    WHERE group_id = @targetGroupId
      AND type = 'file'
      AND deleted_at IS NULL
      AND (
        (source_group_id = @sourceGroupId AND source_message_id = @sourceMessageId)
        OR (
          path = @path
          AND name = @filename
          AND COALESCE(size, 0) = @size
          AND COALESCE(mime_type, '') = @mimeType
        )
      )
    ORDER BY CASE
      WHEN source_group_id = @sourceGroupId AND source_message_id = @sourceMessageId THEN 0
      ELSE 1
    END
    LIMIT 1
  `).get({sourceGroupId:e,targetGroupId:t,sourceMessageId:r.id,path:r.path,filename:r.filename,size:r.size??0,mimeType:r.mimeType??""});if(!i)return null;let a=N(i);return"file"===a.type?a:null},"getBackupCandidateItems",0,function(e,t){if(0===t.length)return[];let r=u(),i=new Map,a=r.prepare(`
    SELECT s.*
    FROM items s
    WHERE s.group_id = @sourceGroupId
      AND s.type = 'file'
      AND s.deleted_at IS NULL
      AND NOT EXISTS (
        SELECT 1
        FROM items t
        WHERE t.group_id = @targetGroupId
          AND ${T}
      )
    ORDER BY s.path, s.date, s.id
  `);for(let r of t)for(let t of a.all({sourceGroupId:e,targetGroupId:r})){let e=N(t);"file"===e.type&&i.set(e.id,e)}return[...i.values()].sort((e,t)=>e.path.localeCompare(t.path)||e.date-t.date||e.id-t.id)},"getDb",0,function(){return u()},"getDiskDbPath",0,function(){return n},"getDiskMeta",0,function(e){let t=u().prepare("SELECT index_message_id FROM disk_meta WHERE group_id = ?").get(e);return t?{indexMessageId:t.index_message_id}:null},"getFavoriteIds",0,function(e){return u().prepare("SELECT item_id FROM favorites WHERE group_id = ? ORDER BY added_at DESC").all(e).map(e=>e.item_id)},"getFavoriteItems",0,function(e){return u().prepare(`
    SELECT i.* FROM items i
    INNER JOIN favorites f ON f.group_id = i.group_id AND f.item_id = i.id
    WHERE i.group_id = ? AND i.deleted_at IS NULL
    ORDER BY f.added_at DESC
  `).all(e)},"getItemById",0,function(e,t){let r=u().prepare("SELECT * FROM items WHERE group_id = ? AND id = ? AND deleted_at IS NULL").get(e,t);return r?N(r):null},"getItemsByIds",0,function(e,t){if(0===t.length)return[];let r=u(),i=t.map(()=>"?").join(", ");return r.prepare(`SELECT id, type, name, path FROM items WHERE group_id = ? AND id IN (${i}) AND deleted_at IS NULL`).all(e,...t)},"getLiveChildCount",0,function(e,t){let r=u(),i=t.endsWith("/")?`${t}%`:`${t}/%`;return r.prepare("SELECT COUNT(*) AS count FROM items WHERE group_id = ? AND deleted_at IS NULL AND (path = ? OR path LIKE ?)").get(e,t,i).count},"getLiveChildIds",0,function(e,t){let r=u(),i=t.endsWith("/")?`${t}%`:`${t}/%`;return r.prepare("SELECT id FROM items WHERE group_id = ? AND deleted_at IS NULL AND (path = ? OR path LIKE ?)").all(e,t,i).map(e=>e.id)},"getTrashedItems",0,function(e){return u().prepare("SELECT * FROM items WHERE group_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC").all(e)},"isDiskDbEmpty",0,function(){return 0===u().prepare("SELECT COUNT(*) AS count FROM items").get().count},"moveItems",0,function(e,t,r,i){if(0===t.length)return;let a=u();a.transaction(()=>{for(let s of t)a.prepare("UPDATE items SET path = ?, name = ? WHERE group_id = ? AND id = ?").run(r,i,e,s)})()},"purgeExpiredItems",0,function(e){let t=u(),r=Date.now()-2592e6,i=t.prepare("SELECT id FROM items WHERE group_id = ? AND deleted_at IS NOT NULL AND deleted_at < ?").all(e,r).map(e=>e.id);if(i.length>0){let r=i.map(()=>"?").join(", ");t.prepare(`DELETE FROM items WHERE group_id = ? AND id IN (${r})`).run(e,...i)}return i},"purgeItemsByIds",0,function(e,t){if(0===t.length)return;let r=u(),i=t.map(()=>"?").join(", ");r.prepare(`DELETE FROM items WHERE group_id = ? AND id IN (${i})`).run(e,...t)},"removeFavorite",0,function(e,t){u().prepare("DELETE FROM favorites WHERE group_id = ? AND item_id = ?").run(e,t)},"renameItem",0,function(e,t,r){u().prepare("UPDATE items SET name = ? WHERE group_id = ? AND id = ?").run(r,e,t)},"replaceGroupItems",0,function(e,t){let r=u(),i=r.prepare("DELETE FROM items WHERE group_id = ?"),a=r.prepare(`
    INSERT OR REPLACE INTO items (
      id, group_id, type, name, path, size, mime_type, date,
      description, author, year, cover_url, category, is_chunked, chunk_ids,
      source_group_id, source_message_id, tags, is_broken
    ) VALUES (
      @id, @groupId, @type, @name, @path, @size, @mimeType, @date,
      @description, @author, @year, @coverUrl, @category, @isChunked, @chunkIds,
      @source_group_id, @source_message_id, @tags, @isBroken
    )
  `);r.transaction(t=>{for(let r of(i.run(e),t))a.run(_(e,r))})(t)},"restoreItemsDb",0,function(e,t){if(0===t.length)return;let r=u(),i=t.map(()=>"?").join(", ");r.prepare(`UPDATE items SET deleted_at = NULL WHERE group_id = ? AND id IN (${i})`).run(e,...t)},"rowsToDiskIndex",0,function(e,t,r=0){let i={"/":[]};for(let e of t){if(null!=e.deleted_at)continue;let t=N(e),r=l(t.path);i[r]||(i[r]=[]);let a=i[r];a&&a.push(t)}let a=new Set,s=new Set;for(let e of Object.values(i))for(let t of e)if("folder"===t.type){let e=function(e){let t=l(e.path);return"/"===t?`/${e.name}`:`${t}/${e.name}`}(t);a.add(e),s.add(e)}else t.path&&"/"!==t.path&&s.add(t.path);for(let e of Object.keys(i))"/"!==e&&s.add(e);for(let t of s)!function(e,t,r,i){let a=l(r).split("/").filter(Boolean);for(let r=0;r<a.length;r++){let s=a[r];if(!s)continue;let n=0===r?"/":`/${a.slice(0,r).join("/")}`,o="/"===n?`/${s}`:`${n}/${s}`;if(t[n]||(t[n]=[]),t[o]||(t[o]=[]),i.has(o))continue;let u=t[n];u&&(u.push({id:function(e,t){let r=`${e}:${l(t)}`,i=0;for(let e=0;e<r.length;e++)i=Math.imul(31,i)+r.charCodeAt(e)|0;return-Math.abs(i||1)}(e,o),type:"folder",name:s,path:n,date:0}),i.add(o))}}(e,i,t,a);return{version:1,updatedAt:Date.now(),indexMessageId:r,items:i}},"setDiskMeta",0,function(e,t){u().prepare(`
    INSERT OR REPLACE INTO disk_meta (group_id, index_message_id, updated_at)
    VALUES (?, ?, ?)
  `).run(e,t,Date.now())},"softDeleteItems",0,function(e,t,r){if(0===t.length)return;let i=u(),a=t.map(()=>"?").join(", ");i.prepare(`UPDATE items SET deleted_at = ? WHERE group_id = ? AND id IN (${a})`).run(r,e,...t)},"updateFileMetadata",0,function(e,t,r){if(0===t.length)return;let i=[],a=[];for(let[e,t]of Object.entries({filename:"name",author:"author",year:"year",description:"description",coverUrl:"cover_url",category:"category",path:"path",tags:"tags",isBroken:"is_broken"}))e in r&&(i.push(`${t} = ?`),a.push("tags"===e?JSON.stringify(r[e]??[]):"isBroken"===e?+!!r[e]:r[e]));if(0===i.length)return;let s=u(),n=t.map(()=>"?").join(", ");s.prepare(`
    UPDATE items
    SET ${i.join(", ")}
    WHERE group_id = ? AND type = 'file' AND deleted_at IS NULL AND (
      id IN (${n})
      OR EXISTS (
        SELECT 1 FROM json_each(COALESCE(items.chunk_ids, '[]'))
        WHERE CAST(json_each.value AS INTEGER) IN (${n})
      )
    )
  `).run(...a,e,...t,...t)},"upsertItems",0,p])}];

//# sourceMappingURL=%5Broot-of-the-server%5D__0cdo-fr._.js.map