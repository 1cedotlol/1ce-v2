// T207: a ZIP written while it is sent. The files go in as they are (an MP3
// does not get smaller), so the total size is known before the first byte.
// Every file is read twice, first for its checksum: that keeps the plain ZIP
// layout every phone opens, with no temporary file and little memory.
import {crc32} from 'node:zlib';

export type ZipEntry={name:string;size:number;open():Promise<AsyncIterable<Uint8Array>>;sent?():Promise<void>};
const LOCAL=30,CENTRAL=46,END=22;
/** Sizes and positions in this format have 32 bits. */
export const ZIP_MAX_BYTES=0xffff_ffff;
export const zipSize=(entries:readonly ZipEntry[]):number=>
 entries.reduce((total,entry)=>total+LOCAL+CENTRAL+2*Buffer.byteLength(entry.name)+entry.size,END);

/** The bytes of a file, or an error when the storage has another size than the database. */
export async function* exactly(entry:Pick<ZipEntry,'size'|'open'>):AsyncGenerator<Uint8Array>{
 let left=entry.size;
 for await(const chunk of await entry.open()){
  left-=chunk.length;
  if(left<0)break;
  yield chunk;
 }
 if(left)throw Error('A stored file has another size');
}

export async function* zipStream(entries:readonly ZipEntry[],at=new Date()):AsyncGenerator<Uint8Array>{
 const central:Buffer[]=[];
 let offset=0;
 for(const entry of entries){
  let crc=0;
  for await(const chunk of exactly(entry))crc=crc32(chunk,crc);
  const name=Buffer.from(entry.name);
  const fields=Buffer.alloc(26); // the part both headers share
  fields.writeUInt16LE(20,0); // version 2.0
  fields.writeUInt16LE(0x0800,2); // the name is UTF-8; method 0 = stored
  fields.writeUInt16LE(at.getHours()<<11|at.getMinutes()<<5|at.getSeconds()>>1,6);
  fields.writeUInt16LE(Math.max(0,at.getFullYear()-1980)<<9|at.getMonth()+1<<5|at.getDate(),8);
  fields.writeUInt32LE(crc,10);
  fields.writeUInt32LE(entry.size,14);
  fields.writeUInt32LE(entry.size,18);
  fields.writeUInt16LE(name.length,22);
  yield Buffer.concat([Buffer.from('PK\x03\x04'),fields,name]);
  yield* exactly(entry);
  await entry.sent?.();
  const head=Buffer.alloc(CENTRAL);
  head.write('PK\x01\x02',0);
  head.writeUInt16LE(20,4);
  fields.copy(head,6);
  head.writeUInt32LE(offset,42);
  central.push(head,name);
  offset+=LOCAL+name.length+entry.size;
 }
 const list=Buffer.concat(central),end=Buffer.alloc(END);
 end.write('PK\x05\x06',0);
 end.writeUInt16LE(entries.length,8);
 end.writeUInt16LE(entries.length,10);
 end.writeUInt32LE(list.length,12);
 end.writeUInt32LE(offset,16);
 yield list;
 yield end;
}
