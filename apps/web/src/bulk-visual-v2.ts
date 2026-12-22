// Bulk visual edit (T181): only the fields the user touched change, so each
// beat keeps its other choices. Pure logic; the window lives in bulk-visual-dialog-v2.
import type {CoverStyleV2} from './cover-templates-v2';

export type BulkVisualItemV2={id:string;coverFileId:number|null;style:CoverStyleV2};
export type BulkVisualPatchV2=Partial<CoverStyleV2>;
export type BulkVisualBodyV2={coverFileId:number|null}|{coverStyle:CoverStyleV2};

/** The value every beat shares, or undefined when the selection is mixed. */
export function sharedStyleValueV2<K extends keyof CoverStyleV2>(items:readonly BulkVisualItemV2[],patch:BulkVisualPatchV2,key:K):CoverStyleV2[K]|undefined{
 if(patch[key]!==undefined)return patch[key] as CoverStyleV2[K];
 const first=items[0]?.style[key];
 return items.every(item=>item.style[key]===first)?first:undefined;
}
/** Requests one beat still needs. `cover` undefined leaves each cover alone. */
export function bulkVisualBodiesV2(item:BulkVisualItemV2,patch:BulkVisualPatchV2,cover?:number|null):BulkVisualBodyV2[]{
 const style={...item.style,...patch},bodies:BulkVisualBodyV2[]=[];
 if(cover!==undefined&&cover!==item.coverFileId)bodies.push({coverFileId:cover});
 if(style.color!==item.style.color||style.template!==item.style.template||style.showTitle!==item.style.showTitle)bodies.push({coverStyle:style});
 return bodies;
}
/**
 * Saves a few beats at a time. A failed beat never stops the others, and the
 * returned items hold what was really saved, so a retry sends only what is left.
 */
export async function saveBulkVisualV2({items,patch,cover,send,onProgress,cancelled=()=>false,parallel=4}:{
 items:readonly BulkVisualItemV2[];patch:BulkVisualPatchV2;cover?:number|null;
 send:(id:string,body:BulkVisualBodyV2)=>Promise<unknown>;
 onProgress?:(done:number,total:number)=>void;cancelled?:()=>boolean;parallel?:number;
}):Promise<{items:BulkVisualItemV2[];changedIds:string[];failed:number;error:string}>{
 const next=[...items],changed=new Set<string>();
 const pending=items.map((item,index)=>({item,index})).filter(({item})=>bulkVisualBodiesV2(item,patch,cover).length);
 let cursor=0,done=0,failed=0,error='';
 const worker=async()=>{
  while(cursor<pending.length&&!cancelled()){
   const {item,index}=pending[cursor++];
   try{
    for(const body of bulkVisualBodiesV2(item,patch,cover)){
     await send(item.id,body);
     next[index]='coverStyle' in body?{...next[index],style:body.coverStyle}:{...next[index],coverFileId:body.coverFileId};
     changed.add(item.id);
    }
   }catch(caught){failed++;error||=caught instanceof Error?caught.message:'Unable to update beat';}
   onProgress?.(++done,pending.length);
  }
 };
 await Promise.all(Array.from({length:Math.min(parallel,pending.length)},worker));
 return {items:next,changedIds:[...changed],failed,error};
}
