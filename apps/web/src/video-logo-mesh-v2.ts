// Outlines of the artist logos in the 9:16 video editor (T229). They are private:
// the API sends them only to an account that may use the template, so no public
// file of the site holds them. Kept in memory until the account changes.
import {apiFetch} from './api-client-v2.ts';

/** Flat [x,y,...] rings, y up: outer ring counter-clockwise, holes clockwise. tris index the rings' points in order. */
export type LogoShapeV2={readonly rings:readonly (readonly number[])[];readonly tris:readonly number[]};
/** `units` is half the logo width; `repeat` draws one of the shapes a second time. */
export type LogoMeshV2={
 readonly units:number;
 readonly shapes:readonly LogoShapeV2[];
 readonly repeat:{readonly shape:number;readonly scale:number;readonly x:number;readonly y:number};
};
export type LogoMeshStateV2=LogoMeshV2|'loading'|'failed'|null;

export const videoLogoMeshPathV2=(id:string)=>'/api/private-templates/'+encodeURIComponent(id);

const numbers=(value:unknown):value is number[]=>Array.isArray(value)&&value.length>0&&value.every(Number.isFinite);
export function isLogoMeshV2(value:unknown):value is LogoMeshV2{
 const {units,shapes,repeat}=(value??{}) as Partial<LogoMeshV2>;
 return Number.isFinite(units)&&units!>0&&Array.isArray(shapes)&&shapes.length>0&&
  shapes.every(shape=>Array.isArray(shape?.rings)&&shape.rings.length>0&&shape.rings.every(numbers)&&numbers(shape.tris))&&
  !!repeat&&[repeat.scale,repeat.x,repeat.y].every(Number.isFinite)&&!!shapes[repeat.shape];
}

const states=new Map<string,LogoMeshStateV2>();
const requests=new Map<string,Promise<LogoMeshV2>>();
const listeners=new Set<()=>void>();
const set=(id:string,state:LogoMeshStateV2)=>{states.set(id,state);for(const tell of listeners)tell();};

export const videoLogoMeshStateV2=(id:string):LogoMeshStateV2=>states.get(id)??null;
export const onVideoLogoMeshV2=(listener:()=>void)=>{listeners.add(listener);return()=>{listeners.delete(listener);};};

/** One request for the picker, the preview and the export. After a failure, the next call tries again. */
export function loadVideoLogoMeshV2(id:string):Promise<LogoMeshV2>{
 const running=requests.get(id);if(running)return running;
 // An answer that arrives after the account changed is not kept.
 const current=()=>requests.get(id)===request;
 const request:Promise<LogoMeshV2>=apiFetch<unknown>(videoLogoMeshPathV2(id),{error:'Unable to load the template.'}).then(mesh=>{
  if(!current()||!isLogoMeshV2(mesh))throw Error('Unable to load the template.');
  set(id,mesh);return mesh;
 }).catch(error=>{if(current()){requests.delete(id);set(id,'failed');}throw error;});
 requests.set(id,request);set(id,'loading');
 return request;
}

/** The next account must ask the API again: it may not have the template. */
export function clearVideoLogoMeshV2(){
 requests.clear();states.clear();for(const tell of listeners)tell();
}
