import type {Writable} from 'node:stream';
import {pipeline} from 'node:stream/promises';

// R2 GetObject bodies vary by runtime and must be checked before iteration.
export type R2ReadableBody=AsyncIterable<Uint8Array>&{destroy?:(error?:Error)=>unknown};
export function isR2ReadableBody(value:unknown):value is R2ReadableBody{
 if(value===null||typeof value!=='object')return false;
 const stream=value as Record<PropertyKey,unknown>;
 return typeof stream[Symbol.asyncIterator]==='function'&&
  (stream.destroy===undefined||typeof stream.destroy==='function');
}
/** Sends a stored file after its headers, at the speed of the client, and stops
 * reading R2 when the client leaves. Any other failure closes this response and
 * is thrown, so the caller's error handler can log it. */
export async function sendR2Body(res:Writable,body:R2ReadableBody):Promise<void>{
 try{await pipeline(body,res);}
 // Leaving also ends the read with an error. Only a response that pipeline itself cut has one.
 catch(error){if(res.errored)throw error;}
}
