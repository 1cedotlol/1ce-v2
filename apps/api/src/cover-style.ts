// Server copy of the coverless artwork vocabulary (apps/web/src/cover-templates-v2.ts).
// A test keeps both lists equal to the web catalog plus its merged legacy ids. Stored as JSONB in library_beats/library_packs.cover_style.
export const COVER_PALETTE_IDS_V2=['plum','navy','petrol','moss','olive','caramel','brick','wine','slate','graphite'] as const;
export const COVER_CD_TEMPLATE_IDS_V2=[
 'boss-cd-anel-luz','boss-cd-cristal','boss-cd-cristal-giro','boss-cd-fosco','boss-cd-impresso','boss-cd-impresso-giro',
 'boss-cd-vinil-giro','boss-cd-vinil-gravado','edu-cd-codigo-barras','edu-cd-cromo','edu-cd-cromo-brilho','edu-cd-ficha',
 'edu-cd-flip','edu-cd-glitch','edu-cd-gota','edu-cd-meio-tom','edu-cd-nanquim','edu-cd-ponto-vermelho','edu-cd-texto-orbita','edu-cd-tribal',
 'edu-cd-contour','edu-cd-echo','edu-cd-eclipse','edu-cd-liquid','edu-cd-op-art','edu-cd-radar','edu-cd-shattered','edu-cd-waveform',
 // T225: the artist's own artwork
 'edu-cd-piropo'
] as const;
export const COVER_PACK_TEMPLATE_IDS_V2=[
 'boss-pack-acrilico','boss-pack-acrilico-brilho','boss-pack-etiqueta','boss-pack-fosco','boss-pack-mecanico','boss-pack-mecanico-giro',
 'boss-pack-sai-gira','edu-pack-cromo','edu-pack-envelope','edu-pack-espinhos','edu-pack-fume','edu-pack-gelo','edu-pack-grade',
 'edu-pack-holo','edu-pack-jewel','edu-pack-jewel-3d','edu-pack-letreiro','edu-pack-malha','edu-pack-obi','edu-pack-scanner',
 'edu-pack-cartridge','edu-pack-cassette','edu-pack-equalizer','edu-pack-floppy','edu-pack-parcel','edu-pack-postage','edu-pack-sampler','edu-pack-zip-bag'
] as const;
export type CoverStyleV2={color:string;template:string|null;showTitle:boolean};
const palette=new Set<string>(COVER_PALETTE_IDS_V2);
const cdTemplates=new Set<string>(COVER_CD_TEMPLATE_IDS_V2);
const packTemplates=new Set<string>(COVER_PACK_TEMPLATE_IDS_V2);

/** Strict parse of a client cover style: null when anything is wrong. */
export function parseCoverStyleV2(input:unknown,kind:'beat'|'pack'):CoverStyleV2|null{
 if(!input||typeof input!=='object'||Array.isArray(input))return null;
 const value=input as Record<string,unknown>;
 if(Object.keys(value).some(key=>!['color','template','showTitle'].includes(key)))return null;
 const color=value.color,template=value.template,showTitle=value.showTitle;
 if(color!=='auto'&&!(typeof color==='string'&&palette.has(color)))return null;
 const templates=kind==='pack'?packTemplates:cdTemplates;
 if(template!==null&&!(typeof template==='string'&&templates.has(template)))return null;
 if(typeof showTitle!=='boolean')return null;
 return {color:color as string,template:template as string|null,showTitle};
}
