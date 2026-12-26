// T198: robots, visit ids, recipient names and percentages. The full flow runs
// on a real PostgreSQL in scripts/t198-share-listens.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {heardPercentV2,isRobotRequestV2,recordLinkListensV2,shareRecipientV2,visitIdOfV2} from '../dist/share-listens.js';

test('previews, crawlers and prefetch are robots; people in in-app browsers are not',()=>{
 for(const agent of ['facebookexternalhit/1.1','WhatsApp/2.23.20.0','TelegramBot (like TwitterBot)','Twitterbot/1.0','Slackbot-LinkExpanding 1.0','Slack-ImgProxy (+https://api.slack.com/robots)',
  'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)','Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)','LinkedInBot/1.0','curl/8.5.0','python-requests/2.32',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 HeadlessChrome/130.0 Safari/537.36'])
  assert.equal(isRobotRequestV2({'user-agent':agent}),true,agent);
 for(const agent of [undefined,'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Instagram 350.0.0',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) [FBAN/FBIOS;FBAV/480.0]',
  'Mozilla/5.0 (Linux; Android 13; CUBOT KINGKONG 9) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36',
  'Mozilla/5.0 (Linux; Android 10; Cubot X30) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36'])
  assert.equal(isRobotRequestV2({'user-agent':agent}),false,agent);
 assert.equal(isRobotRequestV2({'user-agent':'Mozilla/5.0 Chrome/130.0','sec-purpose':'prefetch;prerender'}),true);
});

test('only a random UUID is a visit id',()=>{
 const id='BBF80BDE-7b6a-4b18-8b1f-4e52eb98f776';
 assert.equal(visitIdOfV2({url:'/api/public/shared/x?k=1&v='+id}),id.toLowerCase());
 for(const url of ['/x','/x?v=','/x?v=someone@example.invalid','/x?v='+id+'0'])assert.equal(visitIdOfV2({url}),null,url);
});

test('a recipient is one clean line of up to 80 characters',()=>{
 assert.equal(shareRecipientV2(undefined),null);assert.equal(shareRecipientV2(null),null);
 assert.equal(shareRecipientV2(' DJ\n\tBen  '),'DJ Ben');assert.equal(shareRecipientV2('🎧'.repeat(80)),'🎧'.repeat(80));
 for(const value of ['','  ','x'.repeat(81),7,[],{}])assert.equal(shareRecipientV2(value),undefined);
});

test('percent of the track never exceeds 100 and needs a length',()=>{
 assert.deepEqual([[0,100],[33,100],[97,100],[98,100],[100,100],[9,10],[10,10],[5,0]].map(([heard,length])=>heardPercentV2(heard,length)),[0,33,97,100,100,90,100,null]);
});

test('the owner, robots and invalid reports never reach the database',async()=>{
 const db={async query(){throw Error('no query expected');}};
 const access={ownerId:7,kind:'beat',projectId:'bbf80bde-7b6a-4b18-8b1f-4e52eb98f776',tokenHash:'a'.repeat(64)};
 const item={playId:'aa01aa01-7b6a-4b18-8b1f-4e52eb98f776',beatId:access.projectId,listened:5,heard:5,duration:60};
 const body={visitId:'cc02cc02-7b6a-4b18-8b1f-4e52eb98f776',items:[item]};
 assert.deepEqual(await recordLinkListensV2(db,access,7,false,body),{status:200,data:{ok:true,recorded:0}});
 assert.deepEqual(await recordLinkListensV2(db,access,null,true,body),{status:200,data:{ok:true,recorded:0}});
 for(const bad of [null,{},{...body,visitId:1},{...body,items:{}},{...body,items:[null]},{...body,items:[{...item,listened:36001}]},{...body,items:[{...item,heard:NaN}]},{...body,items:[item,item]}])
  assert.equal((await recordLinkListensV2(db,access,null,false,bad)).status,400);
});
