// T219: one bad request, one lost connection or one stopped download must not
// affect the other people using the API. Real sockets: the test process stops,
// like the API would, when an error has no owner.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {once} from 'node:events';
import {setTimeout as wait} from 'node:timers/promises';

// The smallest server that a pg client accepts: login, then an empty result.
const sockets=new Set();
const ready=Buffer.from([0x5a,0,0,0,5,0x49]);
const postgres=net.createServer(socket=>{
 sockets.add(socket);socket.on('close',()=>sockets.delete(socket));socket.on('error',()=>{});
 let greeted=false;
 socket.on('data',data=>{
  if(!greeted){greeted=true;socket.write(Buffer.concat([Buffer.from([0x52,0,0,0,8,0,0,0,0]),ready]));return;}
  if(data[0]===0x51)socket.write(Buffer.concat([Buffer.from([0x43,0,0,0,13]),Buffer.from('SELECT 0\0'),ready]));
 });
});
postgres.listen(0,'127.0.0.1');await once(postgres,'listening');
Object.assign(process.env,{DATABASE_URL:'postgresql://test:test@127.0.0.1:'+postgres.address().port+'/test',DATABASE_SSL:'false',
 R2_ACCOUNT_ID:'test',R2_ACCESS_KEY_ID:'test',R2_SECRET_ACCESS_KEY:'test',R2_BUCKET_NAME:'test'});
const {apiServer,apiPool}=await import('../dist/server.js');
const {r2Storage}=await import('../dist/storage.js');
apiServer.listen(0,'127.0.0.1');await once(apiServer,'listening');
const port=apiServer.address().port,origin='http://127.0.0.1:'+port;
const logs=[],consoleError=console.error;
console.error=(...args)=>logs.push(args.join(' '));
const healthy=async()=>assert.equal((await fetch(origin+'/health')).status,200);
const until=async(ready,what)=>{for(let i=0;i<200;i++){if(ready())return;await wait(25);}assert.fail(what);};

test.after(async()=>{
 console.error=consoleError;
 apiServer.closeAllConnections();await new Promise(done=>apiServer.close(done));
 await apiPool.end();
 for(const socket of sockets)socket.destroy();
 await new Promise(done=>postgres.close(done));
});

test('an address that cannot be read gets 400',{timeout:10000},async()=>{
 const socket=net.connect(port,'127.0.0.1');
 socket.end('GET // HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');
 let reply='';for await(const chunk of socket)reply+=chunk;
 assert.match(reply,/^HTTP\/1\.1 400 /);
 assert.match(reply,/Invalid request/);
 await healthy();
});

test('a lost database connection, idle or in use, is logged and replaced',{timeout:15000},async()=>{
 const lost=()=>logs.filter(line=>line.includes('v2 database connection lost')).length;
 await apiPool.query('SELECT 1');
 assert.equal(apiPool.idleCount,1);
 for(const socket of sockets)socket.destroy();
 await until(()=>lost()===1,'idle loss not logged');
 const client=await apiPool.connect();
 for(const socket of sockets)socket.destroy();
 await until(()=>lost()===2,'loss in use not logged');
 await assert.rejects(client.query('SELECT 1'));
 client.release();
 await apiPool.query('SELECT 1');
 assert.equal((await fetch(origin+'/health/db')).status,200);
});

// The public avatar route runs through the whole router and streams from R2.
function avatar(t,body){
 const {s3}=r2Storage();
 t.mock.method(apiPool,'query',async()=>({rowCount:1,rows:[{avatar_key:'users/1/avatar/test.png'}]}));
 t.mock.method(s3,'send',async()=>({Body:body}));
}

test('storage that fails during a file ends that response only',{timeout:10000},async t=>{
 avatar(t,(async function*(){yield Buffer.from('first');await wait(50);throw Error('storage connection lost');})());
 const response=await fetch(origin+'/api/public/avatar/1');
 assert.equal(response.status,200);
 await assert.rejects(response.arrayBuffer(),'a cut file must not look complete');
 await until(()=>logs.some(line=>line.includes('storage connection lost')),'failure not logged');
 await healthy();
});

test('a file follows the speed of the client and stops when the client leaves',{timeout:20000},async t=>{
 const chunk=Buffer.alloc(64*1024),total=4000; // 250 MB
 let sent=0,closed=false;
 avatar(t,(async function*(){try{for(;sent<total;sent++){yield chunk;await null;}}finally{closed=true;}})());
 const before=logs.length;
 const socket=net.connect(port,'127.0.0.1');socket.on('error',()=>{});
 socket.pause();
 socket.write('GET /api/public/avatar/1 HTTP/1.1\r\nHost: localhost\r\n\r\n');
 await until(()=>sent>0,'file not started');
 let last=-1;while(last!==sent){last=sent;await wait(300);}
 assert.ok(sent<total/2,'read '+sent+' of '+total+' parts for a client that reads nothing');
 socket.destroy();
 await until(()=>closed,'storage still read after the client left');
 assert.equal(logs.length,before,'a client that leaves is not an error');
 await healthy();
});
