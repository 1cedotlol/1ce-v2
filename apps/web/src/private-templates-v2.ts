// Templates made for one artist (T227): only accounts the server lists in
// GET /auth/me `privateTemplates` can choose them. Showing a saved cover never
// depends on this, so filter pickers with it, not the catalog or the loaders.
import {createContext,createElement,useContext,useMemo,type ReactNode} from 'react';

const PRIVATE_TEMPLATE_IDS_V2:ReadonlySet<unknown>=new Set(['edu-cd-piropo','piropo-logo']);
const NONE:readonly string[]=[];

export const canChooseTemplateV2=(id:unknown,allowed:readonly string[]):boolean=>
 !PRIVATE_TEMPLATE_IDS_V2.has(id)||allowed.includes(id as string);

/** A video editor state holding a template this account cannot use goes back to "None". */
export function withAllowedVideoArtV2<T extends {art?:{template:string|null}}>(state:T,allowed:readonly string[]):T{
 return !state.art||canChooseTemplateV2(state.art.template,allowed)?state:{...state,art:{...state.art,template:null}};
}

const PrivateTemplatesContext=createContext<readonly string[]>(NONE);
/** Private templates of the signed-in account. Missing or malformed means no access. */
export const usePrivateTemplatesV2=()=>useContext(PrivateTemplatesContext);
export function PrivateTemplatesProviderV2({value,children}:{value:unknown;children?:ReactNode}){
 // Every account refresh brings a new array: keep the same one while its ids are the same.
 const key=JSON.stringify(Array.isArray(value)?value.filter(id=>typeof id==='string'):NONE);
 const allowed=useMemo(()=>JSON.parse(key) as readonly string[],[key]);
 return createElement(PrivateTemplatesContext.Provider,{value:allowed},children);
}
