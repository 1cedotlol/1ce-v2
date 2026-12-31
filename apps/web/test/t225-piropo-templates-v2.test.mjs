import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {COVER_TEMPLATES_V2,isCoverTemplateIdV2} from '../src/cover-templates-v2.ts';
import {VIDEO_LOGOS_V2,getVideoLogoV2,normalizeVideoArtV2,videoArtOptionsV2,videoArtTemplatesV2} from '../src/video-art-v2.ts';
import {PIROPO_ASPECT_V2,PIROPO_LOOP_SECONDS_V2,buildPiropoMeshV2,piropoAngleV2} from '../src/video-logo-piropo-v2.ts';
import {isLogoMeshV2} from '../src/video-logo-mesh-v2.ts';

const read=path=>readFileSync(new URL('../src/'+path,import.meta.url),'utf8');
// Not the artist's logo: a square with a square hole, and a triangle drawn twice.
const mesh={units:100,shapes:[
 {rings:[[-100,-40,-20,-40,-20,40,-100,40],[-80,-20,-80,20,-40,20,-40,-20]],tris:[0,1,7,0,7,4,1,2,6,1,6,7,2,3,5,2,5,6,3,0,4,3,4,5]},
 {rings:[[0,-40,40,-40,20,40]],tris:[0,1,2]}
],repeat:{shape:1,scale:1,x:60,y:0}};
const text={beatName:'Night Drive',credit:'@tof',bpm:'140',musicalKey:'F#m'};

test('the Piropo CD is a still disc with its own fixed colours',async()=>{
 const entry=COVER_TEMPLATES_V2.find(item=>item.id==='edu-cd-piropo');
 assert.deepEqual([entry.name,entry.kind,entry.animated,entry.title],['Piropo','cd',false,'none']);
 const {default:asset}=await import('../src/cover-templates-v2/edu-cd-piropo.ts');
 assert.match(asset.markup,/fill="#0a0a0a"/);
 assert.match(asset.markup,/fill="#f5060b"/);
 assert.doesNotMatch(asset.markup+asset.css,/<image|url\(|var\(--h\)/);
});

test('the Piropo logo is a video template only, and drafts keep it',()=>{
 assert.equal(getVideoLogoV2('piropo-logo').name,'Piropo logo');
 assert.equal(getVideoLogoV2('other'),null);
 assert.equal(getVideoLogoV2(null),null);
 for(const logo of VIDEO_LOGOS_V2){
  assert.equal(isCoverTemplateIdV2(logo.id),false);
  assert.ok(!videoArtTemplatesV2.some(entry=>entry.id===logo.id));
  assert.equal(logo.aspect,PIROPO_ASPECT_V2);
 }
 const art={template:'piropo-logo',color:'auto',showTitle:true};
 assert.deepEqual(normalizeVideoArtV2(art),art);
 // Not a cover template: the CD and pack renderer never receives it.
 assert.equal(videoArtOptionsV2(art,text),null);
});

test('the logo makes one full forward turn per loop and starts almost facing the viewer',()=>{
 const turn=Math.PI*2,start=piropoAngleV2(0);
 assert.ok(Math.abs(start-turn)<.5&&Math.abs(start-turn)>.1,String(start));
 assert.ok(Math.abs(piropoAngleV2(PIROPO_LOOP_SECONDS_V2)-start)<1e-9);
 let before=start,sum=0;
 for(let i=1;i<=320;i++){
  const now=piropoAngleV2(i/320*PIROPO_LOOP_SECONDS_V2),step=(now-before+turn)%turn;
  assert.ok(step>0&&step<.05,'step '+i+': '+step);sum+=step;before=now;
 }
 assert.ok(Math.abs(sum-turn)<1e-6);
 assert.equal(piropoAngleV2(NaN),start);
});

test('the logo mesh is closed, sized and has unit normals',()=>{
 const data=mesh;
 const solid=buildPiropoMeshV2(data);
 assert.equal(solid.length%18,0);
 let volume=0,widest=0;
 for(let i=0;i<solid.length;i+=18){
  const [a,b,c]=[0,6,12].map(k=>solid.subarray(i+k,i+k+3));
  volume+=(a[0]*(b[1]*c[2]-b[2]*c[1])-a[1]*(b[0]*c[2]-b[2]*c[0])+a[2]*(b[0]*c[1]-b[1]*c[0]))/6;
  for(const k of [0,6,12]){
   const n=solid.subarray(i+k+3,i+k+6);
   assert.ok(Math.abs(Math.hypot(...n)-1)<1e-4);
   widest=Math.max(widest,Math.abs(solid[i+k]));
  }
 }
 // Volume of the two shapes and the repeat: (4800+1600+1600)/100² × the 0.14 depth.
 assert.ok(Math.abs(volume-.112)<1e-6,String(volume));
 assert.ok(widest>.95&&widest<=1.01,String(widest));
});

test('the renderer loads on demand and draws the preview, the PNG and the MP4',()=>{
 const editor=read('video-editor-v2.tsx');
 for(const file of ['video-editor-v2.tsx','video-art-v2.ts','video-logo-v2.tsx','video-art-raster-v2.ts'])
  assert.doesNotMatch(read(file),/^import (?!type).*video-logo-piropo/m,file);
 assert.match(read('video-logo-v2.tsx'),/import\('\.\/video-logo-piropo-v2\.ts'\)/);
 assert.match(editor,/element\('art',<VideoLogoV2 id=\{artLogo\.id\} seconds=\{progress\}\/>/);
 assert.match(editor,/prepareVideoLogoV2\(artLogo\.id,artSize\)/);
 assert.match(editor,/VIDEO_LOGOS_V2\.filter\(entry=>canChooseTemplateV2\(entry\.id,allowed\)\)\.map/);
});

test('T229: the outlines are not in the site, and a broken answer is refused',()=>{
 assert.equal(existsSync(new URL('../src/video-logo-piropo-mesh-v2.ts',import.meta.url)),false);
 // The renderer holds shaders and settings only, never a list of coordinates.
 assert.doesNotMatch(read('video-logo-piropo-v2.ts'),/(-?\d+,){12}/);
 assert.equal(isLogoMeshV2(mesh),true);
 for(const bad of [null,{},[],{error:'x'},{...mesh,units:0},{...mesh,shapes:[]},{...mesh,repeat:{...mesh.repeat,shape:9}},{...mesh,shapes:[{rings:[['1',2]],tris:[0]}]}])
  assert.equal(isLogoMeshV2(bad),false,JSON.stringify(bad));
});

test('T227: the public pages never list the private templates',()=>{
 for(const file of ['landing-v2.tsx','register-v2.tsx','login.tsx','legal.tsx'])assert.doesNotMatch(read(file),/piropo/i,file);
});
