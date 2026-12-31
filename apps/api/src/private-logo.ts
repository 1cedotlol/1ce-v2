// T228: the outlines of an artist's 3D logo for the 9:16 video. They belong to the
// artist, so they live only in private storage (scripts/t228-upload-piropo-logo.mjs
// puts them there): never in this repository, never in the site's public files.
import {createHash} from 'node:crypto';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {GetObjectCommand} from '@aws-sdk/client-s3';
import {sendJson as send} from './http.js';
import {privateTemplatesV2,TEMPLATE_NOT_AVAILABLE_V2} from './private-templates.js';
import {isR2ReadableBody} from './r2-body.js';
import {r2Storage,type R2Storage} from './storage.js';

const ID='piropo-logo',ROUTE='/api/private-templates/'+ID;
export const PRIVATE_LOGO_KEY_V2='private/templates/'+ID+'.json';
const MAX_BYTES=512*1024,KEEP_MS=10*60_000;
type LogoV2={units:number;shapes:{rings:number[][];tris:number[]}[];repeat:{shape:number;scale:number;x:number;y:number}};
type StoredLogoV2={body:string;etag:string};

const isRecord=(value:unknown):value is Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const isNumber=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value);
const numbers=(value:unknown):value is number[]=>Array.isArray(value)&&value.length>0&&value.every(isNumber);
/** The outlines and nothing else, or null: x,y pairs per ring, and triangles that use existing points. */
export function privateLogoV2(value:unknown):LogoV2|null{
 if(!isRecord(value)||!isNumber(value.units)||value.units<=0||!Array.isArray(value.shapes)||!value.shapes.length)return null;
 const shapes:LogoV2['shapes']=[];
 for(const shape of value.shapes){
  if(!isRecord(shape)||!Array.isArray(shape.rings)||!shape.rings.length||!numbers(shape.tris)||shape.tris.length%3)return null;
  const rings=shape.rings as unknown[];
  if(!rings.every((ring):ring is number[]=>numbers(ring)&&ring.length>=6&&ring.length%2===0))return null;
  const points=rings.reduce((total,ring)=>total+ring.length/2,0);
  if(!shape.tris.every(point=>Number.isInteger(point)&&point>=0&&point<points))return null;
  shapes.push({rings,tris:shape.tris});
 }
 const repeat=value.repeat;
 if(!isRecord(repeat)||!isNumber(repeat.shape)||!shapes[repeat.shape]||!isNumber(repeat.scale)||!isNumber(repeat.x)||!isNumber(repeat.y))return null;
 return {units:value.units,shapes,repeat:{shape:repeat.shape,scale:repeat.scale,x:repeat.x,y:repeat.y}};
}

let kept:{logo:StoredLogoV2;until:number}|null=null;
/** For the tests. */
export function forgetPrivateLogoV2():void{kept=null;}
async function readLogo({s3,bucket}:R2Storage):Promise<StoredLogoV2>{
 if(kept&&kept.until>Date.now())return kept.logo;
 const {Body:stream}=await s3.send(new GetObjectCommand({Bucket:bucket,Key:PRIVATE_LOGO_KEY_V2}),{abortSignal:AbortSignal.timeout(15_000)});
 if(!isR2ReadableBody(stream))throw Error('The logo has no content');
 const parts:Uint8Array[]=[];let size=0;
 for await(const part of stream){
  size+=part.length;
  if(size>MAX_BYTES)throw Error('The logo file is too large');
  parts.push(part);
 }
 const logo=privateLogoV2(JSON.parse(Buffer.concat(parts).toString('utf8')));
 if(!logo)throw Error('The logo file is not valid');
 const body=JSON.stringify(logo);
 kept={logo:{body,etag:'"'+createHash('sha256').update(body).digest('base64url')+'"'},until:Date.now()+KEEP_MS};
 return kept.logo;
}

/** GET /api/private-templates/piropo-logo: only for an account that may use the template (private-templates.ts). */
export async function handlePrivateLogoV2(req:IncomingMessage,res:ServerResponse,pathname:string,
 sessionUser:(req:IncomingMessage)=>Promise<{id:number|string}|null>,storage:()=>R2Storage|null=r2Storage):Promise<boolean>{
 if(pathname!==ROUTE)return false;
 if(req.method!=='GET'){send(res,405,{error:'Method not allowed'},{Allow:'GET'});return true;}
 const user=await sessionUser(req);
 if(!user){send(res,401,{error:'Authentication required'});return true;}
 if(!privateTemplatesV2(user).includes(ID)){send(res,403,TEMPLATE_NOT_AVAILABLE_V2);return true;}
 let logo:StoredLogoV2;
 try{
  const r2=storage();
  if(!r2)throw Error('Storage is not configured');
  logo=await readLogo(r2);
 }catch(error){
  console.error('v2 private logo unavailable',error instanceof Error?error.name:'');
  send(res,503,{error:'This template is unavailable. Please try again.'},{'Retry-After':'60'});return true;
 }
 // The browser may keep it, but asks each time: the permission is checked again.
 const headers={ETag:logo.etag,'Cache-Control':'private, no-cache','X-Content-Type-Options':'nosniff'};
 if((req.headers['if-none-match']||'').split(',').some(tag=>tag.trim().replace(/^W\//,'')===logo.etag)){res.writeHead(304,headers);res.end();return true;}
 res.writeHead(200,{...headers,'Content-Type':'application/json; charset=utf-8'});res.end(logo.body);
 return true;
}
