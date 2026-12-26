import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const vercel=JSON.parse(readFileSync(new URL('../vercel.json',import.meta.url),'utf8'));
const rule=source=>vercel.headers.find(entry=>entry.source===source);
const header=(entry,key)=>entry?.headers.find(item=>item.key===key)?.value;

test('T129 every page gets CSP, nosniff, frame denial and a Permissions-Policy',()=>{
 const all=rule('/(.*)');
 assert.ok(all,'site-wide header rule');
 const csp=header(all,'Content-Security-Policy');
 const directives=Object.fromEntries(csp.split(';').map(part=>part.trim().split(/\s+/)).map(([name,...values])=>[name,values]));
 assert.deepEqual(directives['default-src'],["'self'"]);
 assert.deepEqual(directives['script-src'],["'self'"],'no inline or remote scripts');
 assert.deepEqual(directives['object-src'],["'none'"]);
 assert.deepEqual(directives['frame-ancestors'],["'none'"]);
 assert.deepEqual(directives['base-uri'],["'self'"]);
 // The API serves media and data; uploads PUT straight to the private R2 bucket.
 for(const name of ['img-src','media-src','connect-src'])assert.ok(directives[name].includes('https://1ce-v2-production.up.railway.app'),name);
 assert.ok(directives['connect-src'].some(value=>/^https:\/\/[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/.test(value)),'signed R2 uploads');
 // Previews and the video editor use blob:/data: images, audio and video.
 for(const name of ['img-src','media-src'])for(const value of ['blob:','data:'])assert.ok(directives[name].includes(value),name+' '+value);
 assert.equal(header(all,'X-Content-Type-Options'),'nosniff');
 assert.equal(header(all,'X-Frame-Options'),'DENY');
 assert.match(header(all,'Permissions-Policy'),/camera=\(\), microphone=\(\), geolocation=\(\)/);
});

test('T129 link pages keep no-referrer; the rest of the site sends only the origin cross-site',()=>{
 const quiet=['/app/desktop-upload','/app/desktop-login','/app/desktop-google-drive','/app/desktop-gmail','/app/mcp-authorize'];
 for(const source of ['/shared/(.*)','/d/(.*)','/send/(.*)',...quiet])assert.equal(header(rule(source),'Referrer-Policy'),'no-referrer',source);
 const general=vercel.headers.find(entry=>header(entry,'Referrer-Policy')==='strict-origin-when-cross-origin');
 assert.equal(general.source,'/((?!shared/|d/|send/|app/desktop-upload|app/desktop-login|app/desktop-google-drive|app/desktop-gmail|app/mcp-authorize).*)');
 const pattern=new RegExp('^'+general.source+'$');
 for(const path of ['/app/upload','/app/settings','/app/library'])assert.ok(pattern.test(path),path);
 for(const path of ['/shared/abc','/d/abc/def','/send/abc',...quiet])assert.ok(!pattern.test(path),path);
});
