// T205: the e-mail Gmail receives, read back with a small MIME reader written
// here, and what the person may type. The sending itself: scripts/t205-gmail-send.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {attachmentSize,buildEmail,encodeAttachments,quotedPrintable} from '../dist/email-message.js';
import {gmailConfigV2,gmailOpenFor} from '../dist/gmail-connection.js';
import {emailAddresses,emailItems,emailLinkToken,emailText} from '../dist/pitch-email-review.js';
import {emailErrorText} from '../dist/pitch-email-worker.js';

const words=value=>value.replace(/\?=\r\n =\?/g,'?==?').replace(/=\?UTF-8\?B\?([^?]*)\?=/g,(_,data)=>Buffer.from(data,'base64').toString('latin1'));
const utf8=value=>Buffer.from(value,'latin1').toString('utf8');
function readPart(raw){
 const end=raw.indexOf('\r\n\r\n'),head=raw.slice(0,end),body=raw.slice(end+4);
 const headers=Object.fromEntries(head.replace(/\r\n (?!=\?)/g,' ').split(/\r\n(?! )/).map(line=>[line.slice(0,line.indexOf(':')).toLowerCase(),line.slice(line.indexOf(':')+2)]));
 const boundary=/boundary="([^"]+)"/.exec(headers['content-type'])?.[1];
 if(!boundary)return {headers,body};
 const cuts=('\r\n'+body).split('\r\n--'+boundary);
 assert.equal(cuts[0],'');assert.match(cuts.at(-1),/^--(\r\n)?$/);
 return {headers,parts:cuts.slice(1,-1).map(cut=>readPart(cut.replace(/^\r\n/,'')))};
}
const readText=part=>Buffer.from(part.body.replace(/=\r\n/g,'').replace(/=([0-9A-F]{2})/g,(_,hex)=>String.fromCharCode(parseInt(hex,16))),'latin1').toString('utf8');
function fileName(part){
 const value=part.headers['content-disposition'],plain=/filename="([^"]*)"/.exec(value);
 return plain?plain[1]:decodeURIComponent([...value.matchAll(/filename\*\d+\*=([^; ]*)/g)].map(match=>match[1]).join('').replace(/^UTF-8''/,''));
}
const from={name:'Ygor "1CE", São',email:'me@example.com'};

test('T205 attachments, names and accents arrive exactly as they were reviewed',()=>{
 const files=[{fileName:'Night Drive.mp3',bytes:randomBytes(300_001)},{fileName:'Coração: a lua é um lugar bem longe daqui 🌙🌙🌙.mp3',bytes:randomBytes(57*4096)},{fileName:'Tiny.mp3',bytes:Buffer.from('ID3')}];
 const subject='Batidas de verão 🌞 para você ouvir no carro, na praia e onde mais quiser',message='Olá!\nÉ só ouvir = ok.\n\n.\nlinha '+'longa '.repeat(40)+' ';
 const raw=buildEmail({from,to:'artist@example.com',subject,message},encodeAttachments(files),new Date('2026-12-26T21:00:04Z')).toString('latin1');
 assert.ok(raw.split('\r\n').every(line=>line.length<=998&&!/[\r\n\u0080-\u00ff]/.test(line)),'only short 7-bit lines');
 const mail=readPart(raw);
 assert.equal(utf8(words(mail.headers.subject)),subject);
 assert.equal(utf8(words(mail.headers.from)),'Ygor "1CE", São <me@example.com>');
 assert.equal(mail.headers.to,'<artist@example.com>');
 assert.equal(mail.headers.date,'Sat, 26 Dec 2026 21:00:04 +0000');
 const [text,...attached]=mail.parts;
 assert.deepEqual(text.parts.map(part=>part.headers['content-type']),['text/plain; charset=UTF-8','text/html; charset=UTF-8']);
 assert.equal(readText(text.parts[0]).replace(/\r\n/g,'\n').trimEnd(),message.trimEnd());
 assert.deepEqual(attached.map(part=>[fileName(part),part.headers['content-type'].split(';')[0],Buffer.from(part.body,'base64').equals(files.find(file=>file.fileName===fileName(part)).bytes)]),
  files.map(file=>[file.fileName,'audio/mpeg',true]));
});

test('T205 the size used to choose attachments or links is never below the real one',()=>{
 for(const bytes of [0,1,56,57,58,1_000_003]){
  const real=encodeAttachments([{fileName:'🌙'.repeat(60)+'.mp3',bytes:Buffer.alloc(bytes)}]).bytes.length;
  assert.ok(real<=attachmentSize(bytes),`${bytes}: ${real} > ${attachmentSize(bytes)}`);
 }
});

test('T205 a big selection goes as one link per track, safe inside the HTML',()=>{
 const url='https://1ce.lol/d/'+'t'.repeat(43)+'/11111111-1111-4111-8111-111111111111';
 const mail=readPart(buildEmail({from:{name:'',email:'me@example.com'},to:'a@example.com',subject:'=?x',message:'<b>hi</b>',links:[{title:'A & "B" <i>',url}]},null).toString('latin1'));
 assert.equal(mail.headers.from,'<me@example.com>');
 assert.equal(utf8(words(mail.headers.subject)),'=?x','text that looks encoded is not decoded into something else');
 const [text,html]=mail.parts.map(readText);
 assert.equal(text.replace(/\r\n/g,'\n').trim(),`<b>hi</b>\n\nA & "B" <i>\n${url}`);
 assert.ok(html.includes(`<a href="${url}">A &#38; &#34;B&#34; &#60;i&#62;</a>`)&&!html.includes('<b>'),html);
});

test('T205 nobody can add a header or an address through a text field',()=>{
 for(const bad of [{subject:'a\r\nBcc: x@example.com'},{to:'a@example.com\nBcc: x@example.com'},{from:{name:'a\nb',email:'me@example.com'}}])
  assert.throws(()=>buildEmail({from,to:'a@example.com',subject:'s',message:'',...bad},null),/Invalid e-mail header/);
 assert.equal(quotedPrintable('a=b\t\nfim '),'a=3Db=09\r\nfim=20');
 for(const line of quotedPrintable('é'.repeat(200)).split('\r\n'))assert.ok(line.length<=76);
});

test('T205 addresses: one each, lower case, at most 10, and the message names the wrong one',()=>{
 assert.deepEqual(emailAddresses([' Artist@Example.com','artist@example.com','a.b+c@sub.example.co']),['artist@example.com','a.b+c@sub.example.co']);
 assert.deepEqual(emailAddresses([]),[]);
 for(const bad of ['','a','a@b','a b@example.com','a@example.com,b@example.com','a@@example.com','.a@example.com','a@-example.com','a@example.com\r\nBcc: b@example.com','<a@example.com>','é@example.com','a@exam_ple.com','x'.repeat(65)+'@example.com',5,null])
  assert.throws(()=>emailAddresses([bad]),error=>error.status===400&&error.body.code==='email_invalid',String(bad));
 assert.throws(()=>emailAddresses(['wrong']),error=>error.body.error==='"wrong" is not a valid e-mail address.');
 assert.throws(()=>emailAddresses('a@example.com'),error=>error.body.code==='email_invalid');
 assert.throws(()=>emailAddresses(Array.from({length:11},(_,n)=>n+'@example.com')),error=>error.body.error==='Send to up to 10 addresses at a time.');
});

test('T205 items, subject and message are checked before anything is prepared',()=>{
 const id='11111111-1111-4111-8111-111111111111';
 assert.deepEqual(emailItems([{kind:'beat',id},{kind:'beat',id:id.toUpperCase()},{kind:'pack',id,more:1}]),[{kind:'beat',id},{kind:'pack',id}]);
 for(const bad of [undefined,[],[{kind:'song',id}],[{kind:'beat',id:'x'}],[null],Array.from({length:21},()=>({kind:'beat',id}))])assert.throws(()=>emailItems(bad),error=>error.body.code==='email_invalid');
 assert.deepEqual(emailText({subject:'  Beats 🌙 ',message:' a\r\nb\u0000\rc '}),{subject:'Beats 🌙',message:'a\nb\nc'});
 assert.deepEqual(emailText({subject:'🌙'.repeat(150),message:'🌙'.repeat(2000)}).subject.length,300);
 for(const bad of [{subject:' ',message:''},{subject:'a\nb',message:''},{subject:'a\u2028b',message:''},{subject:'a'.repeat(151),message:''},{subject:'a',message:'b'.repeat(2001)},{subject:'a'}])
  assert.throws(()=>emailText(bad),error=>error.body.code==='email_invalid');
});

test('T205 Gmail stays closed until the address is configured, and opens only for the listed accounts',()=>{
 const env={GOOGLE_DRIVE_CLIENT_ID:'drive',GOOGLE_DRIVE_CLIENT_SECRET:'drive-secret-0123456789'},GMAIL_REDIRECT_URI='https://api.example.com/auth/gmail/callback';
 assert.equal(gmailConfigV2(env),null);
 for(const uri of ['http://api.example.com/auth/gmail/callback','https://api.example.com/auth/google-drive/callback',GMAIL_REDIRECT_URI+'?a=1','x'])assert.equal(gmailConfigV2({...env,GMAIL_REDIRECT_URI:uri}),null);
 const open=(users,owner)=>gmailOpenFor(gmailConfigV2({...env,GMAIL_REDIRECT_URI,GMAIL_SEND_USERS:users}),owner);
 assert.deepEqual([open(undefined,7),open('',7),open('7, 8',7),open('7,8',9),open('all',9),open('all,7',9),open('7x',7),gmailOpenFor(null,7)],[false,false,true,false,true,false,false,false]);
 assert.equal(gmailConfigV2({...env,GMAIL_REDIRECT_URI}).clientId,'drive');
 assert.equal(gmailConfigV2({...env,GMAIL_REDIRECT_URI,GMAIL_CLIENT_ID:'own',GMAIL_CLIENT_SECRET:'own-secret-0123456789'}).clientId,'own');
 assert.equal(gmailConfigV2({...env,GMAIL_REDIRECT_URI,GMAIL_CLIENT_ID:'own'}),null,'half a client is not mixed with the other one');
});

test('T205 the link of an e-mail is the same on a retry and different for everyone else',()=>{
 const track={kind:'pack',projectId:'p'},args=['secret',7,'e','a@example.com',track],token=emailLinkToken(...args);
 assert.match(token,/^[A-Za-z0-9_-]{43}$/);
 assert.equal(emailLinkToken(...args),token);
 for(const [at,value] of [[0,'other'],[1,8],[2,'f'],[3,'b@example.com'],[4,{kind:'beat',projectId:'p'}],[4,{kind:'pack',projectId:'q'}]])assert.notEqual(emailLinkToken(...args.with(at,value)),token);
 assert.equal(emailErrorText(null),null);
 for(const code of ['email_rejected','something_new'])assert.equal(typeof emailErrorText(code),'string');
});
