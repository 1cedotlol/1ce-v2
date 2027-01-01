import type {ReactNode} from 'react';
import {ChevronRight} from 'lucide-react';

/** The address of each screen. In the hash, so a reload, Back and a shared address all work. */
export const userHref=(userId:number|string)=>'#users/'+userId;
/** The users list, or only the accounts that stopped using 1CE in that period. */
export type StoppedDays=30|90;
export const usersHref=(stopped:StoppedDays|null)=>stopped?'#users?stopped='+stopped:'#users';

/** A value nobody measured is a dash, never a zero. */
export const number=(value:number|null|undefined)=>value==null?'—':value.toLocaleString('en-US');
export const count=(value:number,one:string)=>number(value)+' '+one+(value===1?'':'s');
export const line=(...parts:Array<string|false|null|undefined>)=>parts.filter(Boolean).join(' · ');
/** In steps of 1024, like the limits of the plans and the rest of 1CE. */
export function size(bytes:number|null|undefined){
 if(bytes==null)return '—';
 const units=['B','KB','MB','GB','TB'];let value=bytes,unit=0;
 while(value>=1024&&unit<units.length-1){value/=1024;unit++;}
 return (unit&&value<10?value.toFixed(1):String(Math.round(value)))+' '+units[unit];
}
export function ago(iso:string|null|undefined){
 const then=iso?new Date(iso).getTime():NaN;
 if(!Number.isFinite(then))return '—';
 const minutes=Math.max(0,Math.round((Date.now()-then)/60000)),hours=Math.round(minutes/60),days=Math.round(hours/24);
 return minutes<1?'just now':minutes<60?minutes+' min ago':hours<24?hours+' h ago':days<60?days+' d ago':days<730?Math.round(days/30.4)+' months ago':Math.floor(days/365)+' years ago';
}

export const Loading=()=><p className="ad-note" role="status">Loading…</p>;
export const Failure=({text,onRetry}:{text:string;onRetry:()=>void})=><div className="ad-failure"><p className="ad-error" role="alert">{text}</p><button type="button" className="ad-ghost-button" onClick={onRetry}>Try again</button></div>;
/** Page title and, on its right, what changes the whole page. */
export const Head=({title,children}:{title:string;children?:ReactNode})=><div className="ad-head"><h1 tabIndex={-1}>{title}</h1>{children}</div>;

export type Tile={title:string;value:string;note?:ReactNode;href?:string;onOpen?:()=>void;alert?:boolean};
/** Numbers at a glance. A tile is a link or a button only when it leads somewhere. */
export const Tiles=({items}:{items:Tile[]})=><ul className="ad-tiles">{items.map(({title,value,note,href,onOpen,alert})=><li key={title} className={alert?'is-alert':undefined}>
 <span>{href?<a href={href}>{title}</a>:onOpen?<button type="button" onClick={onOpen}>{title}</button>:title}</span><b>{value}</b>{note&&<small>{note}</small>}{(href||onOpen)&&<ChevronRight size={15} aria-hidden="true"/>}</li>)}</ul>;
