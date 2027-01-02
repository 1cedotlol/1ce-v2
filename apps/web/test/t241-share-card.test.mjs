// T241: the API draws the card of an uploaded cover for the Cloudflare site.
// It has to be the same picture, byte for byte, as the one api/share.ts draws.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import sharp from 'sharp';
import {composeCard} from '../api/share.ts';
import {composeCard as apiCard} from '../../api/src/share-card-image.ts';

const drawing=path=>{
 const source=readFileSync(new URL(path,import.meta.url),'utf8').replace(/\r/g,'');
 const from=source.indexOf("/** The card's backdrop"),to=source.indexOf('\n}\n',source.indexOf('export async function composeCard'));
 assert.ok(from>0&&to>from,path);
 return source.slice(from,to);
};

test('T241 the API and the Vercel site share the same drawing code',()=>{
 assert.equal(drawing('../../api/src/share-card-image.ts'),drawing('../api/share.ts'));
});

test('T241 both draw the same bytes for every kind of cover',async()=>{
 const noise=await sharp({create:{width:700,height:500,channels:3,noise:{type:'gaussian',mean:120,sigma:40},background:'#000'}}).png().toBuffer();
 const plain=(width,height,background,channels=3)=>sharp({create:{width,height,channels,background}});
 const covers={
  'colour jpeg':await plain(900,900,'#b0281e').jpeg().toBuffer(),
  'grey png':await plain(400,700,'#777777').png().toBuffer(),
  'see-through webp':await plain(500,500,{r:20,g:90,b:200,alpha:.4},4).webp().toBuffer(),
  'turned phone photo':await sharp(noise).jpeg().withMetadata({orientation:6}).toBuffer(),
  'tiny png':await plain(3,2,'#22cc66').png().toBuffer()
 };
 for(const [name,cover] of Object.entries(covers))for(const kind of ['beat','pack']){
  const [mine,theirs]=await Promise.all([apiCard(cover,kind),composeCard(cover,kind)]);
  assert.ok(Buffer.from(mine).equals(Buffer.from(theirs)),name+' '+kind);
  const {format,width,height}=await sharp(mine).metadata();
  assert.deepEqual([format,width,height],['jpeg',1200,630],name);
 }
});
