import { v2 as webdav } from 'webdav-server';

class SimpleFS extends webdav.FileSystem {
    constructor() { super(new webdav.FileSystemSerializer()); }
    _fastExistCheck(ctx, path, cb) { cb(null, path.isRoot()); }
    _readDir(path, ctx, cb) { cb(null, []); }
    _type(path, ctx, cb) { cb(null, webdav.ResourceType.Directory); }
    _size(path, ctx, cb) { cb(null, 0); }
}

const server = new webdav.WebDAVServer({
    port: 1902,
    httpAuthentication: new webdav.HTTPDigestAuthentication(new webdav.SimpleUserManager(), 'Realm'),
    rootFileSystem: new SimpleFS()
});
server.start(() => console.log('Started 1902'));
