// T228: puts the outlines of the Piropo 3D logo in the private storage, where
// GET /api/private-templates/piropo-logo reads them. The JSON file stays outside
// this repository: {units,shapes:[{rings,tris}],repeat:{shape,scale,x,y}}.
//   node scripts/t228-upload-piropo-logo.mjs <file.json>            only checks the file
//   node scripts/t228-upload-piropo-logo.mjs <file.json> --upload   uploads and reads it back
// --upload needs the API's R2_* variables and a build (pnpm build). Running it again replaces the file.
import {readFile} from 'node:fs/promises';
import {GetObjectCommand,PutObjectCommand} from '@aws-sdk/client-s3';
import {PRIVATE_LOGO_KEY_V2,privateLogoV2} from '../dist/private-logo.js';
import {r2Storage} from '../dist/storage.js';

const [file,mode]=process.argv.slice(2);
if(!file||(mode!==undefined&&mode!=='--upload'))throw Error('Usage: node scripts/t228-upload-piropo-logo.mjs <file.json> [--upload]');
const logo=privateLogoV2(JSON.parse(await readFile(file,'utf8')));
if(!logo)throw Error('This is not a valid logo file');
const body=JSON.stringify(logo);
console.log(`Valid: ${logo.shapes.length} shapes, ${body.length} bytes.`);
if(mode==='--upload'){
 const storage=r2Storage();
 if(!storage)throw Error('The R2_* variables are missing');
 const {s3,bucket}=storage;
 await s3.send(new PutObjectCommand({Bucket:bucket,Key:PRIVATE_LOGO_KEY_V2,Body:body,ContentType:'application/json'}));
 const saved=await (await s3.send(new GetObjectCommand({Bucket:bucket,Key:PRIVATE_LOGO_KEY_V2}))).Body.transformToString();
 if(saved!==body)throw Error('The stored file differs from the local one');
 console.log('Uploaded and read back: '+PRIVATE_LOGO_KEY_V2);
}else console.log('Nothing was uploaded: add --upload.');
