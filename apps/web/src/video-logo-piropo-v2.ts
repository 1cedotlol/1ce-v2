// "Piropo" template of the 9:16 video editor (T225): the artist's logo as a
// solid chrome piece that turns around its vertical axis. Drawn with plain
// WebGL so the preview, the PNG and the MP4 show the same picture at any time.
// The outlines are private: the API sends them (video-logo-mesh-v2.ts), so they
// must never be written in this app, whose files anyone can download.
import type {LogoMeshV2,LogoShapeV2} from './video-logo-mesh-v2.ts';

/** One full turn, in seconds. */
export const PIROPO_LOOP_SECONDS_V2=3.2;
/** Seconds into the turn at time 0: almost facing the viewer, with depth showing. */
const START=2.97;
/** Drawing box: width / height. The logo never leaves it while it turns. */
export const PIROPO_ASPECT_V2=2.4;
const DEPTH=0.14,CAMERA=3.7,MARGIN=1.09;

/** Turn at `seconds`, in radians: slower while the name faces the viewer. */
export function piropoAngleV2(seconds:number):number{
 const time=Number.isFinite(seconds)?seconds:0;
 const p=(time+START)/PIROPO_LOOP_SECONDS_V2%1*Math.PI*2;
 return p-0.62*Math.sin(p);
}

/** Interleaved position + normal triangles of the extruded logo. */
export function buildPiropoMeshV2({units,shapes,repeat}:LogoMeshV2):Float32Array{
 const out:number[]=[];
 const push=(x:number,y:number,z:number,nx:number,ny:number,nz:number)=>{out.push(x,y,z,nx,ny,nz);};
 const add=(shape:LogoShapeV2,scale=1,dx=0,dy=0)=>{
  const rings=shape.rings.map(ring=>{
   const points:[number,number][]=[];
   for(let i=0;i<ring.length;i+=2)points.push([(ring[i]*scale+dx)/units,(ring[i+1]*scale+dy)/units]);
   return points;
  });
  const flat=rings.flat(),half=DEPTH/2;
  for(let i=0;i<shape.tris.length;i+=3){
   const [a,b,c]=[flat[shape.tris[i]],flat[shape.tris[i+1]],flat[shape.tris[i+2]]];
   for(const p of [a,b,c])push(p[0],p[1],half,0,0,1);
   for(const p of [a,c,b])push(p[0],p[1],-half,0,0,-1);
  }
  for(const ring of rings){
   const count=ring.length;
   // Outward normal of each edge; neighbours blend on curves and stay sharp on corners.
   const edge=ring.map((p,i)=>{const q=ring[(i+1)%count],l=Math.hypot(q[0]-p[0],q[1]-p[1])||1;return [(q[1]-p[1])/l,(p[0]-q[0])/l];});
   const blend=(own:number[],other:number[])=>{
    if(own[0]*other[0]+own[1]*other[1]<0.72)return own;
    const x=own[0]+other[0],y=own[1]+other[1],l=Math.hypot(x,y)||1;return [x/l,y/l];
   };
   for(let i=0;i<count;i++){
    const p=ring[i],q=ring[(i+1)%count];
    const n=blend(edge[i],edge[(i-1+count)%count]),m=blend(edge[i],edge[(i+1)%count]);
    push(p[0],p[1],-half,n[0],n[1],0);push(q[0],q[1],-half,m[0],m[1],0);push(q[0],q[1],half,m[0],m[1],0);
    push(p[0],p[1],-half,n[0],n[1],0);push(q[0],q[1],half,m[0],m[1],0);push(p[0],p[1],half,n[0],n[1],0);
   }
  }
 };
 for(const shape of shapes)add(shape);
 add(shapes[repeat.shape],repeat.scale,repeat.x,repeat.y);
 return new Float32Array(out);
}
// Weak: goes away with the outlines when the account changes.
const built=new WeakMap<LogoMeshV2,Float32Array>();

const VERTEX=`attribute vec3 p;attribute vec3 n;uniform vec2 turn;varying vec3 world;varying vec3 normal;
vec3 rotate(vec3 v){return vec3(turn.x*v.x+turn.y*v.z,v.y,-turn.y*v.x+turn.x*v.z);}
void main(){world=rotate(p);normal=rotate(n);float w=(${CAMERA.toFixed(3)}-world.z)/${CAMERA.toFixed(3)};
 gl_Position=vec4(world.x/${MARGIN.toFixed(3)},world.y*${PIROPO_ASPECT_V2.toFixed(3)}/${MARGIN.toFixed(3)},-world.z*.4*w,w);}`;
// A small studio: white front and left, grey right, dark band above and below the horizon.
const FRAGMENT=`precision highp float;varying vec3 world;varying vec3 normal;
float ramp(float a,float b,float x){return smoothstep(a,b,x);}
void main(){
 vec3 n=normalize(normal),r=reflect(normalize(world-vec3(0.,0.,${CAMERA.toFixed(3)})),n);
 float side=degrees(atan(r.x,r.z)),up=degrees(asin(clamp(r.y,-1.,1.)));
 float around=mix(.94,.84,ramp(-34.,-16.,side));
 around=mix(around,1.,ramp(-13.,-5.,side));around=mix(around,.7,ramp(2.,12.,side));
 around=mix(around,.42,ramp(12.,40.,side));around=mix(around,.38,ramp(40.,100.,side));around=mix(around,.94,ramp(150.,179.,side));
 float above=mix(.98,.2,ramp(16.,20.,up));above=mix(above,.32,ramp(26.,44.,up));above=mix(above,.84,ramp(48.,53.,up));above=mix(above,.55,ramp(66.,88.,up));
 float below=mix(.98,.42,ramp(16.,20.,-up));below=mix(below,.24,ramp(24.,44.,-up));below=mix(below,.72,ramp(48.,53.,-up));below=mix(below,.4,ramp(66.,88.,-up));
 float band=up>0.?above:below;
 float light=mix(around,band,ramp(10.,17.,abs(up)));
 float warm=ramp(-60.,-90.,side)*ramp(-140.,-110.,side);
 gl_FragColor=vec4(light*mix(vec3(1.,.985,.985),vec3(1.,.95,.92),warm),1.);}`;

export type PiropoLogoV2={
 readonly canvas:HTMLCanvasElement;
 /** Draws the logo as it is `seconds` after the start. */
 render:(seconds:number)=>void;
 /** New width in real pixels; draw again after it. */
 resize:(width:number)=>void;
 dispose:()=>void;
};

/** Flat front view, for browsers without WebGL. */
function drawFlat(canvas:HTMLCanvasElement,{units,shapes,repeat}:LogoMeshV2){
 const g=canvas.getContext('2d');if(!g)return;
 const k=canvas.width/2/MARGIN/units;
 const add=(path:Path2D,shape:LogoShapeV2,scale=1,dx=0,dy=0)=>{
  for(const ring of shape.rings){
   for(let i=0;i<ring.length;i+=2){
    const x=canvas.width/2+(ring[i]*scale+dx)*k,y=canvas.height/2-(ring[i+1]*scale+dy)*k;
    if(i)path.lineTo(x,y);else path.moveTo(x,y);
   }
   path.closePath();
  }
 };
 g.clearRect(0,0,canvas.width,canvas.height);
 const light=g.createLinearGradient(0,0,canvas.width,0);
 light.addColorStop(0,'#fff');light.addColorStop(.55,'#f4f0f0');light.addColorStop(1,'#8f8a8c');g.fillStyle=light;
 for(const shape of shapes){const path=new Path2D();add(path,shape);g.fill(path,'evenodd');}
 const path=new Path2D();add(path,shapes[repeat.shape],repeat.scale,repeat.x,repeat.y);g.fill(path,'evenodd');
}

/** `width` in real pixels; the height follows PIROPO_ASPECT_V2. */
export function createPiropoLogoV2(width:number,data:LogoMeshV2):PiropoLogoV2{
 const canvas=document.createElement('canvas');
 const resize=(next:number)=>{
  const px=Math.max(64,Math.min(2400,Math.round(next))),height=Math.round(px/PIROPO_ASPECT_V2);
  if(canvas.width!==px||canvas.height!==height){canvas.width=px;canvas.height=height;}
 };
 resize(width);
 const gl=canvas.getContext('webgl',{alpha:true,antialias:true,premultipliedAlpha:true});
 if(!gl)return {canvas,render:()=>drawFlat(canvas,data),resize,dispose:()=>{}};
 let turn:WebGLUniformLocation|null=null,count=0,disposed=false;
 const setup=()=>{
  const program=gl.createProgram()!;
  for(const [type,source] of [[gl.VERTEX_SHADER,VERTEX],[gl.FRAGMENT_SHADER,FRAGMENT]] as const){
   const shader=gl.createShader(type)!;gl.shaderSource(shader,source);gl.compileShader(shader);gl.attachShader(program,shader);
  }
  gl.linkProgram(program);
  if(!gl.getProgramParameter(program,gl.LINK_STATUS)&&!gl.isContextLost())throw Error('Piropo logo: '+gl.getProgramInfoLog(program));
  gl.useProgram(program);
  const mesh=built.get(data)??buildPiropoMeshV2(data);built.set(data,mesh);count=mesh.length/6;
  gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());gl.bufferData(gl.ARRAY_BUFFER,mesh,gl.STATIC_DRAW);
  for(const [name,offset] of [['p',0],['n',12]] as const){
   const at=gl.getAttribLocation(program,name);gl.enableVertexAttribArray(at);gl.vertexAttribPointer(at,3,gl.FLOAT,false,24,offset);
  }
  turn=gl.getUniformLocation(program,'turn');
  gl.enable(gl.DEPTH_TEST);gl.enable(gl.CULL_FACE);gl.clearColor(0,0,0,0);
 };
 setup();
 let last=0;
 const render=(seconds:number)=>{
  last=seconds;if(disposed||gl.isContextLost())return;
  const angle=piropoAngleV2(seconds);
  gl.viewport(0,0,canvas.width,canvas.height);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
  gl.uniform2f(turn,Math.cos(angle),Math.sin(angle));gl.drawArrays(gl.TRIANGLES,0,count);
 };
 const lost=(event:Event)=>event.preventDefault(),restored=()=>{if(!disposed){setup();render(last);}};
 canvas.addEventListener('webglcontextlost',lost);canvas.addEventListener('webglcontextrestored',restored);
 return {canvas,render,resize,dispose:()=>{
  disposed=true;canvas.removeEventListener('webglcontextlost',lost);canvas.removeEventListener('webglcontextrestored',restored);
  gl.getExtension('WEBGL_lose_context')?.loseContext();
 }};
}
