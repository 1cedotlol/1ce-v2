// T226: templates drawn for one artist, offered to that artist's account only.
// PIROPO_USER_IDS (Railway variable) lists account ids, comma separated, like
// ADMIN_USER_IDS. Ids, not usernames: a username can change hands. Empty or
// missing: nobody. An admin has no access unless the list names the account too.
// Only choosing a template is limited: whoever opens a project still sees its cover.
import type {CoverStyleV2} from './cover-style.js';

type AccountV2={id:number|string};
/** The cover (cover-style.ts) and the logo of the 9:16 video, which exists only in the web app. */
export const PIROPO_TEMPLATE_IDS_V2=['edu-cd-piropo','piropo-logo'] as const;
export const TEMPLATE_NOT_AVAILABLE_V2={error:'This template is not available for your account'};
const privateIds=new Set<string>(PIROPO_TEMPLATE_IDS_V2);
const list=(value:string|undefined)=>(value||'').split(',').map(item=>item.trim()).filter(Boolean);

/** The private templates this account may use. */
export function privateTemplatesV2(user:AccountV2|null|undefined):string[]{
 return user&&list(process.env.PIROPO_USER_IDS).includes(String(user.id))?[...PIROPO_TEMPLATE_IDS_V2]:[];
}
/** The signed-in account as /auth/me and the profile edits answer it. */
export function withPrivateTemplatesV2<T extends AccountV2>(user:T|null):(T&{privateTemplates:string[]})|null{
 return user&&{...user,privateTemplates:privateTemplatesV2(user)};
}
/** May this account save this cover style? `user` is whoever makes the change, not the project's owner. */
export function coverStyleAllowedV2(user:AccountV2,style:CoverStyleV2|null):boolean{
 return !style?.template||!privateIds.has(style.template)||privateTemplatesV2(user).includes(style.template);
}
