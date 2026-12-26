// T205: the pack ZIP the server streams. Checked field by field with a reader
// written here, so a wrong header, checksum or size cannot pass unseen.
import test from 'node:test';
import assert from 'node:assert/strict';
import {crc32} from 'node:zlib';
import {zipSizeV2,zipStreamV2} from '../dist/share-zip.js';

const file=(name,body,chunk=3)=>{
 const bytes=Buffer.from(body),out={name,size:bytes.length,opened:0,closed:0};
 out.open=async()=>{out.opened++;return (async function*(){try{for(let i=0;i<bytes.length;i+=chunk)yield bytes.subarray(i,i+chunk);}finally{out.closed++;}})();};
 return out;
};
const collect=async stream=>{const parts=[];for await(const part of stream)parts.push(Buffer.from(part));return Buffer.concat(parts);};
function readZip(zip){
 const end=zip.length-22;
 assert.equal(zip.readUInt32LE(end),0x06054b50);
 const count=zip.readUInt16LE(end+10);
 assert.equal(zip.readUInt16LE(end+8),count);
 let at=zip.readUInt32LE(end+16);
 assert.equal(at+zip.readUInt32LE(end+12),end,'the directory ends where the end record starts');
 return Array.from({length:count},()=>{
  assert.equal(zip.readUInt32LE(at),0x02014b50);
  const local=zip.readUInt32LE(at+42),nameSize=zip.readUInt16LE(at+28),size=zip.readUInt32LE(at+24);
  assert.equal(zip.readUInt32LE(local),0x04034b50);
  // "Version needed" to the name length: the same 24 bytes in both headers.
  assert.deepEqual(zip.subarray(local+4,local+28),zip.subarray(at+6,at+30));
  assert.equal(zip.readUInt16LE(at+8),0x0800,'UTF-8 name, sizes known up front');
  assert.equal(zip.readUInt16LE(at+10),0,'stored, not compressed');
  assert.equal(zip.readUInt32LE(at+20),size);
  const name=zip.toString('utf8',at+46,at+46+nameSize);
  assert.equal(zip.toString('utf8',local+30,local+30+nameSize),name);
  const body=zip.subarray(local+30+nameSize,local+30+nameSize+size);
  assert.equal(crc32(body),zip.readUInt32LE(at+16),name);
  const day=zip.readUInt16LE(at+14),time=zip.readUInt16LE(at+12);
  at+=46+nameSize;
  return {name,body:body.toString(),date:[(day>>9)+1980,day>>5&15,day&31,time>>11,time>>5&63,(time&31)*2]};
 });
}

test('T205 the ZIP holds every track with a right checksum and exactly the announced size',async()=>{
 const files=[file('01 Night Drive.mp3','ID3 first track'),file('02 Coração 🌙.mp3','ID3 second, a bit longer')];
 const zip=await collect(zipStreamV2(files,new Date('2026-12-26T21:15:42Z')));
 assert.equal(zip.length,zipSizeV2(files));
 assert.deepEqual(readZip(zip),[
  {name:'01 Night Drive.mp3',body:'ID3 first track',date:[2026,12,26,21,15,42]},
  {name:'02 Coração 🌙.mp3',body:'ID3 second, a bit longer',date:[2026,12,26,21,15,42]}
 ]);
 assert.deepEqual(files.map(item=>[item.opened,item.closed]),[[2,2],[2,2]],'read once to check, once to send');
});

test('T205 a track that changed size in the storage stops the ZIP instead of corrupting it',async()=>{
 for(const change of [-1,1]){
  const bad=file('01 A.mp3','ID3 track');bad.size+=change;
  await assert.rejects(collect(zipStreamV2([bad])),/does not match/);
 }
});

test('T205 leaving halfway closes the storage read',async()=>{
 const item=file('01 A.mp3','ID3 track');
 const stream=zipStreamV2([item]);
 await stream.next();await stream.next();await stream.return();
 assert.deepEqual([item.opened,item.closed],[2,2]);
});

test('T205 what does not fit in a plain ZIP is refused up front',()=>{
 const one=(size,name='a.mp3')=>({name,size,open:async()=>{throw Error('never opened');}});
 assert.equal(zipSizeV2([]),null);
 assert.equal(zipSizeV2([one(0)]),null);
 assert.equal(zipSizeV2([one(5,'x'.repeat(256))]),null);
 assert.equal(zipSizeV2([one(2**31),one(2**31)]),null,'over 4 GB');
 assert.equal(zipSizeV2([one(5)]),30+46+22+2*5+5);
 assert.equal(zipSizeV2(Array.from({length:1025},()=>one(1))),null);
});
