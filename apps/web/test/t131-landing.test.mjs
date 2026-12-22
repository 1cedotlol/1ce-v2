import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync,statSync} from 'node:fs';

const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const landing=read('src/landing-v2.tsx');
const css=read('src/landing-v2.css');
const main=read('src/main.tsx');
const html=read('index.html');
// ['file','template-id'] pairs of a const list in the landing source.
const pairs=(source,name)=>[...source.match(new RegExp(`const ${name}=\\[([\\s\\S]*?)\\] as const`))[1].matchAll(/\['([\w-]+)','([\w-]+)'\]/g)].map(match=>[match[1],match[2]]);
const publicFile=path=>new URL('../public'+path,import.meta.url);

test('T131 landing CTAs, legal links and copy rules',()=>{
 assert.ok((landing.match(/to="\/register"[^>]*>Join the beta</g)||[]).length>=2,'Join the beta goes to the beta page');
 assert.ok((landing.match(/to="\/login"[^>]*>Log in</g)||[]).length>=2,'Log in goes to login');
 assert.match(landing,/to="\/terms">Terms of Service</);
 assert.match(landing,/to="\/privacy">Privacy Policy</);
 // No sales, payments or Studio OS: they are not live.
 assert.doesNotMatch(landing,/studio os|checkout|payment|pricing|\bsell\b|\bsale/i);
 // 1CE Desktop is not out: it is announced without a price or a date.
 assert.match(landing,/>Coming soon</);
 assert.doesNotMatch(landing,/[$€£]\s?\d|R\$|per month|\/mo\b/i);
 // No track codes (A1, B3·B4…) anywhere, as asked by Ygor.
 assert.doesNotMatch(landing,/\b[AB]\d\b/);
 for(const title of ['Loop it. Talk on it.','Lock it. Send it.','Let them drop it.','Keep every take.','Turn it vertical.','1CE Desktop'])assert.ok(landing.includes(title),title);
});

test('T131 images are local WebP, sized and lazy below the fold',()=>{
 const sources=[...landing.matchAll(/\/landing\/[\w-]+\.webp/g)].map(match=>match[0]);
 assert.ok(sources.length>0);
 assert.doesNotMatch(landing,/https?:\/\//,'no remote assets (CSP)');
 assert.doesNotMatch(landing,/dangerouslySetInnerHTML|<script/);
 assert.match(landing,/srcSet=\{screen\.sizes/);
 assert.match(landing,/loading="lazy" decoding="async"/);
 // Captures and discs carry a version, so a new picture never shows the cached old one (T187).
 assert.equal(landing.split('.webp${ART}').length-1,3);
 const small=[...pairs(landing,'heroDiscs').map(([file])=>`disc-${file}`),...pairs(landing,'stripCovers').map(([file])=>`cover-${file}`)];
 assert.equal(small.length,18);
 for(const name of small){const file=publicFile(`/landing/${name}.webp`);assert.ok(existsSync(file),name);assert.ok(statSync(file).size<40_000,name)}
 const shots=[...landing.matchAll(/\{name:'([\w-]+)',w:\d+,h:\d+,sizes:\[([\d,]+)\]\}/g)].flatMap(match=>match[2].split(',').map(size=>`${match[1]}-${size}`));
 assert.equal(shots.length,26);
 for(const name of [...shots,'logo-450','logo-900']){
  const file=publicFile(`/landing/${name}.webp`);assert.ok(existsSync(file),name);assert.ok(statSync(file).size<200_000,name);
 }
 // The use case captures are drawn about 815px wide on a 1920px screen (T184): keep 2x files.
 for(const name of ['portal','versions','beat','video','home','desktop'])assert.ok(shots.some(shot=>shot.startsWith(name+'-')&&Number(shot.split('-').pop())>=1600),name);
 // Pictures the settings page borrows from this folder.
 for(const name of ['cover-01','cover-07','cover-12','cover-19'])assert.ok(existsSync(publicFile(`/landing/${name}.webp`)),name);
 assert.match(css,/url\(\/fonts\/BarlowCondensed-Bold-latin\.woff2\)/);
 assert.ok(existsSync(publicFile('/fonts/BarlowCondensed-Bold-latin.woff2')));
 assert.match(css,/overflow-x:clip/,'no sideways scroll');
});

test('T131 page title, description and social preview',()=>{
 assert.match(landing,/document\.title='1CE — Press every beat'/);
 assert.match(html,/<meta name="description" content="[^"]+"\/>/);
 for(const key of ['og:title','og:description','og:url','og:type'])assert.match(html,new RegExp(`property="${key}" content="[^"]+"`),key);
 assert.match(html,/property="og:image" content="https:\/\/1ce\.lol\/landing\/og-1200x630\.jpg"/);
 assert.match(html,/name="twitter:card" content="summary_large_image"/);
 assert.ok(existsSync(publicFile('/landing/og-1200x630.jpg')));
});
