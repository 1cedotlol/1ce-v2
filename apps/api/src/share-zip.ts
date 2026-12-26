// T205: the ZIP of a shared pack, streamed by the server. The browser saves one
// normal file and nothing is built in its memory. Tracks are stored as they are
// (no compression). Each one is read twice: first for the checksum, so the
// header is complete and every phone opens the file, then to send it. Memory
// use does not grow with the pack.
import {crc32} from 'node:zlib';

export type ZipFileV2={name:string;size:number;open:()=>Promise<AsyncIterable<Uint8Array>>};

const LOCAL=30,CENTRAL=46,END=22,LIMIT=0xffffffff,MAX_FILES=1024;
const nameBytes=(file:ZipFileV2)=>Buffer.byteLength(file.name,'utf8');

/** The exact size of the ZIP, or null when these files do not fit in a plain ZIP. */
export function zipSizeV2(files:readonly ZipFileV2[]):number|null{
 if(!files.length||files.length>MAX_FILES)return null;
 let total=END;
 for(const file of files){
  if(!Number.isSafeInteger(file.size)||file.size<1||!file.name||nameBytes(file)>255)return null;
  total+=LOCAL+CENTRAL+2*nameBytes(file)+file.size;
 }
 return total<=LIMIT?total:null;
}

/** The bytes of one file; throws when the storage does not hold exactly `size`. */
export async function* exactBytesV2(file:ZipFileV2):AsyncGenerator<Uint8Array>{
 let read=0;
 for await(const chunk of await file.open()){
  read+=chunk.length;
  if(read>file.size)break;
  yield chunk;
 }
 if(read!==file.size)throw Error('Stored file size does not match');
}

function dosTime(date:Date):[number,number]{
 return [date.getUTCHours()<<11|date.getUTCMinutes()<<5|date.getUTCSeconds()>>1,
  Math.max(0,date.getUTCFullYear()-1980)<<9|date.getUTCMonth()+1<<5|date.getUTCDate()];
}
/** The fields the local and the central headers share, from "version needed" to the name length. */
function commonFields(target:Buffer,at:number,file:ZipFileV2,crc:number,[time,day]:[number,number]):void{
 target.writeUInt16LE(20,at);
 target.writeUInt16LE(0x0800,at+2); // the name is UTF-8
 target.writeUInt16LE(time,at+6);
 target.writeUInt16LE(day,at+8);
 target.writeUInt32LE(crc,at+10);
 target.writeUInt32LE(file.size,at+14);
 target.writeUInt32LE(file.size,at+18);
 target.writeUInt16LE(nameBytes(file),at+22);
}

/** Check `zipSizeV2` first: it is the Content-Length of this stream. */
export async function* zipStreamV2(files:readonly ZipFileV2[],now=new Date()):AsyncGenerator<Uint8Array>{
 const stamp=dosTime(now),central:Buffer[]=[];
 let offset=0;
 for(const file of files){
  let crc=0;
  for await(const chunk of exactBytesV2(file))crc=crc32(chunk,crc);
  const name=Buffer.from(file.name,'utf8');
  const local=Buffer.alloc(LOCAL);
  local.writeUInt32LE(0x04034b50,0);
  commonFields(local,4,file,crc,stamp);
  yield Buffer.concat([local,name]);
  yield* exactBytesV2(file);
  const entry=Buffer.alloc(CENTRAL);
  entry.writeUInt32LE(0x02014b50,0);
  entry.writeUInt16LE(20,4);
  commonFields(entry,6,file,crc,stamp);
  entry.writeUInt32LE(offset,42);
  central.push(entry,name);
  offset+=LOCAL+name.length+file.size;
 }
 const directory=Buffer.concat(central),end=Buffer.alloc(END);
 end.writeUInt32LE(0x06054b50,0);
 end.writeUInt16LE(files.length,8);
 end.writeUInt16LE(files.length,10);
 end.writeUInt32LE(directory.length,12);
 end.writeUInt32LE(offset,16);
 yield Buffer.concat([directory,end]);
}
