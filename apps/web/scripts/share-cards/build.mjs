// Draws public/share-cards/<template>-<color>.jpg, the pictures that chats show
// for a shared link (see api/share.ts). Run after adding or changing a template:
//   node scripts/share-cards/build.mjs            every card
//   node scripts/share-cards/build.mjs edu-cd     only ids that start with edu-cd
// Needs Chrome (set CHROME to its path when it is not in the usual place). When
// a card that is already live changes, raise CARDS in api/share.ts.
import {spawn} from 'node:child_process';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {availableParallelism,tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import sharp from 'sharp';
import {createServer} from 'vite';

const WORKERS=Math.min(8,Math.max(2,Math.floor(availableParallelism()/2))),only=process.argv[2]??'';
const root=fileURLToPath(new URL('../..',import.meta.url)),out=join(root,'public/share-cards');
const chromePath=process.env.CHROME??({win32:'C:/Program Files/Google/Chrome/Application/chrome.exe',darwin:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'}[process.platform]??'google-chrome');
const sleep=ms=>new Promise(done=>setTimeout(done,ms));
mkdirSync(out,{recursive:true});
const server=await createServer({root,logLevel:'warn',server:{host:'127.0.0.1',port:5398}});
await server.listen();
const page=server.resolvedUrls.local[0]+'scripts/share-cards/index.html';

async function worker(index){
 const profile=mkdtempSync(join(tmpdir(),'share-cards-')),port=9700+index;
 const chrome=spawn(chromePath,['--headless=new','--disable-gpu','--hide-scrollbars','--remote-debugging-port='+port,'--user-data-dir='+profile,'about:blank'],{stdio:'ignore'});
 try{
  let target;
  for(let i=0;i<100&&!target;i++){await sleep(150);target=await fetch('http://127.0.0.1:'+port+'/json').then(r=>r.json()).then(list=>list.find(entry=>entry.type==='page')).catch(()=>null)}
  const socket=new WebSocket(target.webSocketDebuggerUrl),waiting=new Map();let id=0;
  await new Promise((done,fail)=>{socket.onopen=done;socket.onerror=fail});
  socket.onmessage=event=>{const message=JSON.parse(event.data);waiting.get(message.id)?.(message);waiting.delete(message.id)};
  const send=(method,params={})=>new Promise((done,fail)=>{waiting.set(++id,message=>message.error?fail(new Error(message.error.message)):done(message.result));socket.send(JSON.stringify({id,method,params}))});
  const run=async expression=>{const {result,exceptionDetails}=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(exceptionDetails)throw new Error(exceptionDetails.exception?.description??exceptionDetails.text);return result.value};
  await send('Emulation.setDeviceMetricsOverride',{width:1200,height:630,deviceScaleFactor:1,mobile:false});
  await send('Page.navigate',{url:page});
  // The first run may reload the page once while Vite prepares its dependencies.
  for(let i=0;i<150&&!await run('!!window.show').catch(()=>false);i++)await sleep(200);
  await sleep(1500);
  const cards=(await run('window.cards')).filter(([template])=>template.startsWith(only)).filter((_,n)=>n%WORKERS===index);
  for(const [template,color] of cards){
   await run('window.show('+JSON.stringify(template)+','+JSON.stringify(color)+')');
   const {data}=await send('Page.captureScreenshot',{format:'png'});
   writeFileSync(join(out,template+'-'+color+'.jpg'),await sharp(Buffer.from(data,'base64')).jpeg({quality:72,mozjpeg:true}).toBuffer());
  }
  socket.close();
  return cards.length;
 }finally{
  const closed=new Promise(done=>chrome.once('exit',done));chrome.kill();await closed;
  try{rmSync(profile,{recursive:true,force:true,maxRetries:5})}catch{/* a leftover temp profile is harmless */}
 }
}
try{
 const counts=await Promise.all(Array.from({length:WORKERS},(_,index)=>worker(index)));
 console.log(counts.reduce((sum,n)=>sum+n,0)+' cards in public/share-cards');
}finally{await server.close()}
