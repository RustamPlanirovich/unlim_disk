module.exports=[19057,e=>{"use strict";var a=e.i(22734),t=e.i(14747),p=e.i(85148);let n=t.default.join(process.cwd(),"data"),s=t.default.join(n,"backup-events.db"),i=null;e.s(["getBackupEventsDbPath",0,function(){return s},"insertBackupEvent",0,function(e){(i?i:(a.default.existsSync(n)||a.default.mkdirSync(n,{recursive:!0}),(i=new p.default(s)).pragma("journal_mode = WAL"),i.pragma("foreign_keys = ON"),i.exec(`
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
  `).run({id:e.id,groupId:e.groupId,eventType:e.eventType,messageId:e.messageId??null,timestamp:e.timestamp,filename:e.filename??null,path:e.path??null,payloadJson:JSON.stringify(e.payload)})}])}];

//# sourceMappingURL=src_lib_backup_eventsDb_ts_0_mv-iu._.js.map