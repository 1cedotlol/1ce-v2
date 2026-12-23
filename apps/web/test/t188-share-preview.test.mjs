import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync,readdirSync} from 'node:fs';
import sharp from 'sharp';
import {composeCard,handleShare,shareHtml,shareTags} from '../api/share.ts';
import {COVER_PALETTE_V2,COVER_TEMPLATES_V2,resolveCoverColorV2} from '../src/cover-templates-v2.ts';

const vercel=JSON.parse(readFileSync(new URL('../vercel.json',import.meta.url),'utf8'));
const cards=new URL('../public/share-cards/',import.meta.url);
const token='a'.repeat(43),origin='https://1ce.lol';
const beat={id:'p1',owner_id:7,kind:'beat',title:'Night Drive',author:'Ana',bpm:'140',track_count:1,cover_file_id:null,cover_style:{template:'edu-cd-cromo',color:'navy',showTitle:true}};
const fileOf=image=>new URL(new URL(image).pathname.replace('/share-cards/',''),cards);

/** Runs the function with the API answering `routes[path]` and lists what it asked for. */
async function run(query,routes){
 const real=globalThis.fetch,asked=[];
 globalThis.fetch=async url=>{const path=new URL(url).pathname.replace('/api/public/shared/'+token,'');asked.push(path);const answer=routes[path];if(answer instanceof Error)throw answer;return answer??new Response('{}',{status:404})};
 try{const response=await handleShare(new Request(origin+'/api/share?'+query,{headers:{'x-forwarded-host':'1ce.lol'}}));return {response,asked}}
 finally{globalThis.fetch=real}
}
const answer=(preview,status=200)=>Response.json({preview},{status});

test('T188 the published function can find the template list',()=>{
 // Vercel compiles api/share.ts to .js; without this its import still says .ts and the function dies.
 const {compilerOptions}=JSON.parse(readFileSync(new URL('../tsconfig.json',import.meta.url),'utf8'));
 assert.equal(compilerOptions.rewriteRelativeImportExtensions,true);
});

test('T188 every template has a card in every colour, and no card is left over',()=>{
 const wanted=COVER_TEMPLATES_V2.flatMap(entry=>COVER_PALETTE_V2.map(color=>entry.id+'-'+color.id+'.jpg')).sort();
 assert.deepEqual(readdirSync(cards).sort(),wanted,'run node scripts/share-cards/build.mjs');
});

test('T188 a beat link shows its title, facts and its own template in its own colour',()=>{
 const tags=shareTags(origin,token,beat);
 assert.equal(tags.title,'Night Drive');
 assert.equal(tags.description,'Beat by Ana · 140 BPM · Listen on 1CE');
 assert.match(tags.image,/^https:\/\/1ce\.lol\/share-cards\/edu-cd-cromo-navy\.jpg\?v=\d+$/);
});

test('T188 a pack link counts its beats, and automatic colours match the app',()=>{
 const pack={...beat,id:'p2',kind:'pack',title:'Winter Pack',author:null,bpm:null,track_count:4,cover_style:null};
 const tags=shareTags(origin,token,pack);
 assert.equal(tags.description,'Pack · 4 beats · Listen on 1CE');
 assert.equal(shareTags(origin,token,{...pack,track_count:1}).description,'Pack · 1 beat · Listen on 1CE');
 const auto=resolveCoverColorV2('auto','p2:7','pack');
 assert.ok(tags.image.includes('-'+auto.id+'.jpg'),tags.image);
 assert.ok(existsSync(fileOf(tags.image)),tags.image);
});

test('T188 an uploaded cover is used, and a new upload gets a new address',()=>{
 assert.equal(shareTags(origin,token,{...beat,cover_file_id:55}).image,origin+'/shared/'+token+'/card.jpg?v=55');
});

test('T188 a title cannot write HTML into the page',()=>{
 const html=shareHtml(origin,shareTags(origin,token,{...beat,title:'"><script>alert(1)</script>\n',author:"O'Neil & co"}));
 assert.doesNotMatch(html,/<script/);
 assert.match(html,/content="&#34;&#62;&#60;script&#62;alert\(1\)&#60;\/script&#62;"/);
 assert.match(html,/O&#39;Neil &#38; co/);
});

test('T188 password, off, unknown and failing links show the plain 1CE preview',async()=>{
 for(const [name,reply] of [['password',Response.json({passwordRequired:true},{status:401})],['off',new Response('{}',{status:404})],['broken',new Error('offline')],['odd',Response.json({preview:{kind:'folder',title:'x'}})]]){
  const {response}=await run('token='+token,{'/preview':reply}),html=await response.text();
  assert.equal(response.status,200,name);
  assert.match(html,/property="og:title" content="1CE — Press every beat"/,name);
  assert.match(html,/landing\/og-1200x630\.jpg/,name);
 }
 const {response,asked}=await run('token=../../admin',{});
 assert.deepEqual(asked,[],'an odd token never reaches the API');
 assert.doesNotMatch(await response.text(),/admin/);
});

test('T188 the robot page reads only the endpoint that does not count as an open',async()=>{
 const {response,asked}=await run('token='+token,{'/preview':answer(beat)}),html=await response.text();
 assert.deepEqual(asked,['/preview']);
 assert.equal(response.headers.get('cache-control'),'no-store');
 assert.match(html,/property="og:title" content="Night Drive"/);
 assert.ok(html.includes('property="og:url" content="'+origin+'/shared/'+token+'"'));
});

test('T188 uploaded covers become a 1200x630 JPEG for beats and packs',async()=>{
 const art=await sharp({create:{width:300,height:400,channels:3,background:'#c04020'}}).png().toBuffer();
 for(const kind of ['beat','pack']){
  const {width,height,format}=await sharp(await composeCard(art,kind)).metadata();
  assert.deepEqual([width,height,format],[1200,630,'jpeg'],kind);
 }
 const {response,asked}=await run('token='+token+'&card=1',{'/preview':answer({...beat,cover_file_id:55}),'/cover/55':new Response(art)});
 assert.deepEqual(asked,['/preview','/cover/55']);
 assert.equal(response.headers.get('content-type'),'image/jpeg');
 const broken=await run('token='+token+'&card=1',{'/preview':answer({...beat,cover_file_id:55}),'/cover/55':new Response('not a picture')});
 assert.equal(broken.response.status,302);
 assert.equal(broken.response.headers.get('location'),origin+'/landing/og-1200x630.jpg');
});

test('T188 only preview robots leave the normal page',()=>{
 const at=source=>vercel.rewrites.findIndex(rule=>rule.source===source);
 const robots=vercel.rewrites[at('/shared/:token')],spa=at('/((?!assets/).*)');
 assert.ok(at('/shared/:token')<spa&&at('/shared/:token/card.jpg')<spa&&at('/shared/:token/card.jpg')>=0);
 const [rule]=robots.has;
 assert.deepEqual([robots.has.length,rule.type,rule.key],[1,'header','user-agent']);
 const matches=agent=>new RegExp('^(?:'+rule.value+')$').test(agent);
 for(const agent of ['facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)','meta-externalagent/1.1','WhatsApp/2.23.20.0 A','Twitterbot/1.0','TelegramBot (like TwitterBot)','Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)','Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_11_1) AppleWebKit/601.2.4 (KHTML, like Gecko) Version/9.0.1 Safari/601.2.4 facebookexternalhit/1.1 Facebot Twitterbot/1.0'])assert.ok(matches(agent),agent);
 // People opening the link inside an app must still get the real page.
 for(const agent of ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22B83 Instagram 360.0.0.30.109 (iPhone15,2; iOS 18_1; en_US)','Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/490.0;]','Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 [Pinterest/iOS]','Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36','Mozilla/5.0 (Linux; Android 14) Chrome/131.0 Mobile Safari/537.36 Snapchat/13.0'])assert.ok(!matches(agent),agent);
});
