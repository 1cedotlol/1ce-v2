// T226: templates drawn for one artist, offered to that artist's account only.
// PIROPO_USER_IDS (Railway variable) lists account ids, comma separated, like
// ADMIN_USER_IDS. Ids, not usernames: a username can change hands. Empty or
// missing: nobody. An admin has no access unless the list names the account too.
// Only choosing a template is limited: whoever opens a project still sees its cover.
import type {ProjectKindV2,QueryableV2} from '../../../packages/shared/contracts.js';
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
/**
 * May this account save this cover style? `user` is whoever makes the change, not the project's owner.
 * The editor sends the whole style for a new color, so a project may keep the private template it already has.
 * Call it inside the owner's transaction, after the access check.
 */
export async function coverStyleAllowedV2(db:QueryableV2,user:AccountV2,style:CoverStyleV2|null,project:{kind:ProjectKindV2;id:string;ownerId:number}):Promise<boolean>{
 const template=style?.template;
 if(!template||!privateIds.has(template)||privateTemplatesV2(user).includes(template))return true;
 const table=project.kind==='beat'?'library_beats':'library_packs';
 const stored=await db.query("SELECT cover_style->>'template' AS template FROM "+table+' WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL',[project.id,project.ownerId]);
 // A missing project is the caller's 404.
 return !stored.rows.length||stored.rows[0].template===template;
}
