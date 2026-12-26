import test from 'node:test';
import assert from 'node:assert/strict';
import {crc32} from 'node:zlib';
import {ZIP_MAX_BYTES,zipSize,zipStream} from '../dist/zip-stream.js';

async function* pieces(bytes,size=7){for(let at=0;at<bytes.length;at+=size)yield bytes.subarray(at,at+size);}
const entry=(name,bytes,extra={})=>({name,size:bytes.length,open:async()=>pieces(bytes),...extra});
const all=async source=>{const out=[];for await(const chunk of source)out.push(Buffer.from(chunk));return Buffer.concat(out);};

test('the ZIP has the announced size and describes every file in both places',async()=>{
 const files=[['01 Noite é 夜 😀.mp3',Buffer.from('ID3-first-track-bytes')],['02 Plain.mp3',Buffer.from('ID3-2')]];
 const order=[],entries=files.map(([name,bytes])=>entry(name,bytes,{sent:async()=>{order.push(name);}}));
 const zip=await all(zipStream(entries,new Date(2026,11,26,15,42,30)));
 assert.equal(zip.length,zipSize(entries));
 assert.deepEqual(order,files.map(([name])=>name));
 const end=zip.length-22;
 assert.equal(zip.readUInt32LE(end),0x06054b50);
 assert.deepEqual([zip.readUInt16LE(end+8),zip.readUInt16LE(end+10)],[2,2]);
 const list=zip.readUInt32LE(end+16);
 assert.equal(list+zip.readUInt32LE(end+12),end,'the list ends where the end record starts');
 let at=list;
 for(const [name,bytes] of files){
  assert.equal(zip.readUInt32LE(at),0x02014b50);
  const nameLength=zip.readUInt16LE(at+28),local=zip.readUInt32LE(at+42);
  assert.equal(zip.toString('utf8',at+46,at+46+nameLength),name);
  assert.equal(zip.readUInt32LE(local),0x04034b50);
  assert.deepEqual(zip.subarray(local+4,local+30),zip.subarray(at+6,at+32),'both headers say the same');
  assert.deepEqual([zip.readUInt16LE(local+6),zip.readUInt16LE(local+8)],[0x0800,0],'UTF-8 name, stored, sizes known up front');
  assert.deepEqual([zip.readUInt16LE(local+10),zip.readUInt16LE(local+12)],[15<<11|42<<5|15,46<<9|12<<5|26]);
  assert.deepEqual([zip.readUInt32LE(local+14),zip.readUInt32LE(local+18),zip.readUInt32LE(local+22)],[crc32(bytes),bytes.length,bytes.length]);
  const from=local+30+nameLength;
  assert.deepEqual(zip.subarray(from,from+bytes.length),bytes);
  at+=46+nameLength;
 }
 assert.equal(at,end);
 assert.equal(ZIP_MAX_BYTES,2**32-1);
});

test('a file with another size stops the ZIP before that file, and it is not counted',async()=>{
 for(const size of [3,9]){
  const sent=[],good=entry('01 a.mp3',Buffer.from('12345'),{sent:async()=>{sent.push(1);}});
  const bad={...entry('02 b.mp3',Buffer.from('12345'),{sent:async()=>{sent.push(2);}}),size};
  const out=[];
  await assert.rejects(async()=>{for await(const chunk of zipStream([good,bad]))out.push(chunk);},/another size/);
  assert.deepEqual(sent,[1]);
  assert.ok(!Buffer.concat(out).includes('02 b.mp3'));
 }
});

test('stopping early closes the file that was open',async()=>{
 let closed=0;
 const open=async()=>(async function*(){try{yield Buffer.from('123');yield Buffer.from('45');}finally{closed++;}})();
 for await(const chunk of zipStream([{name:'a.mp3',size:5,open}]))if(chunk.length===3)break;
 assert.equal(closed,2,'the checksum pass and the interrupted one');
});
