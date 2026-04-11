import { v2 as webdav } from 'webdav-server';

const userManager = new webdav.SimpleUserManager();
const user = userManager.addUser('admin', 'admin', true);
const priv = new webdav.SimplePathPrivilegeManager();
priv.setRights(user, '/', [ 'all' ]);

const server = new webdav.WebDAVServer({
    port: 1901,
    httpAuthentication: new webdav.HTTPDigestAuthentication(userManager, 'Unlimited Drive Logon'),
    privilegeManager: priv
});

server.start(() => console.log('Started on 1901'));
