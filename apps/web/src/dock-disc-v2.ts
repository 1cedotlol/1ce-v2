// T164: what the player dock shows as its disc. It mirrors ProjectCoverV2 so a
// templated beat or pack never falls back to the grey placeholder vinyl.
import {coverColorCssV2,coverTemplateRecordBoxV2,normalizeCoverStyleV2,resolveCoverColorV2,
 resolveCoverTemplateIdV2,type CoverColorV2} from './cover-templates-v2.ts';

type DockTrackV2={
 id:string;owner_id:number;cover_file_id?:number|null;cover_style?:unknown;
 queue_pack_id?:string|null;queue_pack_cover_file_id?:number|null;queue_pack_cover_style?:unknown;
};
export type DockDiscV2=
 // A beat without cover art: its CD template, as on the Library card.
 |{mode:'cd';templateId:string|null;color:CoverColorV2;showTitle:boolean}
 // A pack template with its own disc: that disc, inside the dock vinyl.
 |{mode:'record';templateId:string;color:CoverColorV2;showTitle:boolean;discColor:string}
 // Plain vinyl. undefined keeps the cover image, null is the neutral disc.
 |{mode:'vinyl';discColor:string|null|undefined};

export function dockDiscV2(track:DockTrackV2,coverUrl:string,sampledColor:string|null|undefined):DockDiscV2{
 if(track.queue_pack_id){
  // A pack with its own image keeps the colour sampled from that image.
  if(track.queue_pack_cover_file_id)return {mode:'vinyl',discColor:sampledColor};
  const style=normalizeCoverStyleV2(track.queue_pack_cover_style,'pack-frame');
  const color=resolveCoverColorV2(style.color,track.queue_pack_id+':'+track.owner_id,'pack-frame');
  const discColor=coverColorCssV2(color);
  const templateId=style.template===null?null:resolveCoverTemplateIdV2('pack-frame',style.template);
  if(templateId&&coverTemplateRecordBoxV2(templateId))return {mode:'record',templateId,color,showTitle:style.showTitle,discColor};
  return {mode:'vinyl',discColor};
 }
 const style=normalizeCoverStyleV2(track.cover_style,'cd');
 if(!coverUrl&&(style.template!==null||!track.cover_file_id)){
  return {mode:'cd',templateId:style.template,color:resolveCoverColorV2(style.color,track.id+':'+track.owner_id,'cd'),showTitle:style.showTitle};
 }
 return {mode:'vinyl',discColor:sampledColor};
}
