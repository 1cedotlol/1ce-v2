// Calls to /api/admin/* (contract: docs/admin-api.md). Show `error`, decide on `code`.
const api=import.meta.env.VITE_API_URL;

export type TwoFactor={enabled:boolean;verified:boolean;required:boolean;recoveryCodesLeft:number};
export type AdminMe={admin:true;userId:number;twoFactor:TwoFactor};

/** Fired when the server refuses a call, so the page asks again who is signed in. */
export const ACCESS_CHANGED='ad-access-changed';

export class AdminError extends Error{
 constructor(message:string,readonly status:number,readonly code:string|null){super(message);}
}

export async function call<T>(path:string,init?:RequestInit):Promise<T>{
 const response=await fetch(api+path,{credentials:'include',cache:'no-store',...init,headers:init?.body?{'Content-Type':'application/json'}:undefined});
 const data=await response.json().catch(()=>({}));
 if(response.ok)return data as T;
 const code=typeof data.code==='string'?data.code:null;
 // The two-step check lasts 12 hours and the session can end at any moment.
 // A 404 with a code is about one account or request, not about who is signed in.
 if(response.status===403||response.status===404&&!code)window.dispatchEvent(new Event(ACCESS_CHANGED));
 throw new AdminError(typeof data.error==='string'?data.error:'Request failed',response.status,code);
}
export const post=<T,>(path:string,body:object={})=>call<T>(path,{method:'POST',body:JSON.stringify(body)});
export const messageOf=(caught:unknown)=>caught instanceof Error?caught.message:'Request failed';
export const aborted=(caught:unknown)=>caught instanceof DOMException&&caught.name==='AbortError';

export const label=(value:string)=>value[0].toUpperCase()+value.slice(1);
const format=(iso:string|null,options:Intl.DateTimeFormatOptions)=>{if(!iso)return '';const date=new Date(iso);return Number.isFinite(date.getTime())?date.toLocaleString('en-GB',options):'';};
export const day=(iso:string|null)=>format(iso,{day:'2-digit',month:'short',year:'numeric'});
export const moment=(iso:string|null)=>format(iso,{day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'});
