import React,{useEffect,useState} from 'react';
import {ArrowLeft,Check,RotateCcw,Moon,Sun,Play,Pause,SkipBack,SkipForward,Heart,Bell,Search,Home,Globe,Upload,Share2} from 'lucide-react';
import {THEMES_V2,themeByIdV2,themeLogoV2,type ThemeIdV2,type ThemeV2,type ThemeModeV2,themeVariantV2} from './theme-v2';
import './customize-settings-v2.css';

// Settings > Themes: a page of its own with a large live preview of the app.
// Hover/focus on a theme applies it to the whole app at once (the preview uses
// the same CSS variables, so it follows); leaving restores the saved theme;
// clicking saves it. Cover art keeps its own colors, as in the app.
const CARDS=[
 {cover:'01',title:'Midnight Run',meta:'Pack · 6 tracks'},
 {cover:'07',title:'Velvet Drill',meta:'Beat · 140 BPM'},
 {cover:'12',title:'Sao Paulo Nights',meta:'Pack · 8 tracks'},
 {cover:'19',title:'Chrome Heart',meta:'Beat · 92 BPM'},
];
const WAVE=[22,40,58,34,72,50,88,64,40,76,92,58,30,66,84,46,70,52,36,80,60,42,74,56,32,62,86,48,26,54,68,44,78,38,58,30];

export function ThemePreviewV2({theme}:{theme:ThemeIdV2}){
 return <div className="onece-customize-preview" aria-hidden="true">
  <div className="ocp-body">
   <div className="ocp-header">
    <img className="ocp-logo" src={themeLogoV2(theme)} alt=""/>
    <span className="ocp-nav"><b><Home size={12}/>Home</b><span><Globe size={12}/>World</span><span><Upload size={12}/>Upload</span></span>
    <span className="ocp-tools"><span className="ocp-icon"><Bell size={13}/><i className="ocp-badge"/></span><span className="ocp-avatar"/></span>
   </div>
   <div className="ocp-title">
    <div><strong>Home</strong><small>24 projects</small></div>
    <span className="ocp-search"><Search size={12}/>Search</span>
    <span className="ocp-button ocp-primary"><Share2 size={12}/>Share</span>
    <span className="ocp-button ocp-accent"><Upload size={12}/>Upload</span>
   </div>
   <div className="ocp-folders"><span className="ocp-chip is-on">Trap 2026</span><span className="ocp-chip">Drill</span><span className="ocp-chip">Placements</span><span className="ocp-chip">Sold</span></div>
   <div className="ocp-grid">{CARDS.map((card,index)=><div className={'ocp-card '+(index===2?'is-pack':'is-cd')} key={card.cover}>
    <span className="ocp-art"><img src={`/landing/cover-${card.cover}.webp`} alt="" loading="lazy" decoding="async"/><span className="ocp-art-play">{index===1?<Pause size={13} fill="currentColor"/>:<Play size={13} fill="currentColor"/>}</span></span>
    <strong>{card.title}</strong><small>{index===1&&<span className="ocp-eq"><i/><i/><i/></span>}{card.meta}</small>
   </div>)}</div>
  </div>
  <div className="ocp-player">
   <img src="/landing/cover-07.webp" alt=""/>
   <div className="ocp-track"><strong>Velvet Drill</strong><small>140 BPM · F# minor</small></div>
   <span className="ocp-controls"><SkipBack size={14}/><span className="ocp-play"><Play size={14} fill="currentColor"/></span><SkipForward size={14}/></span>
   <span className="ocp-time">1:12</span>
   <div className="ocp-wave">{WAVE.map((height,index)=><i key={index} className={index<14?'is-played':index===14?'is-cursor':''} style={{height:height+'%'}}/>)}</div>
   <span className="ocp-time">3:05</span>
   <Heart size={14} className="ocp-heart" fill="currentColor"/>
  </div>
 </div>;
}

// T153: arrow keys move between theme cards (focus previews the theme).
function moveFocusV2(event:React.KeyboardEvent<HTMLDivElement>){
 const step={ArrowRight:1,ArrowLeft:-1,ArrowDown:3,ArrowUp:-3}[event.key as 'ArrowRight'];
 if(!step)return;
 const cards=[...event.currentTarget.querySelectorAll<HTMLButtonElement>('.onece-theme-card')];
 const index=cards.indexOf(document.activeElement as HTMLButtonElement);
 const next=cards[Math.min(cards.length-1,Math.max(0,(index<0?0:index+step)))];
 if(next){event.preventDefault();next.focus();}
}

const MINI_WAVE=[40,64,48,82,58,92,70,46,76,54,88,62,38,72,50,66];

// T148: each theme is a small window painted in its own colors, so the
// gallery reads at a glance without hovering.
function ThemeCardV2({option,current,saving,onPreview,onPreviewEnd,onPick}:{option:ThemeV2;current:boolean;saving:boolean;onPreview:()=>void;onPreviewEnd:()=>void;onPick:()=>void}){
 const t=option.tokens;
 const colors={'--t-bg':t.background,'--t-surface':t.surface,'--t-top':t.surfaceTop,'--t-alt':t.surfaceAlt,'--t-accent':t.accent,'--t-text':t.text,'--t-muted':t.textMuted,'--t-border':t.border,'--t-idle':t.waveIdle} as React.CSSProperties;
 return <button type="button" className="onece-theme-card" aria-pressed={current} disabled={saving} aria-label={option.name+(current?' (in use)':'')}
  onPointerEnter={event=>{if(event.pointerType==='mouse')onPreview();}} onPointerLeave={event=>{if(event.pointerType==='mouse')onPreviewEnd();}}
  onFocus={onPreview} onBlur={onPreviewEnd} onClick={onPick}>
  <span className="otc-mini" style={colors} aria-hidden="true">
   <span className="otc-top"><img src={option.logo} alt=""/><span className="otc-nav"><i className="is-on"/><i/><i/></span><span className="otc-dot"/></span>
   <span className="otc-tiles"><i><b/></i><i/><i/></span>
   <span className="otc-player"><span className="otc-play"/><span className="otc-wave">{MINI_WAVE.map((height,index)=><i key={index} className={index<6?'is-played':''} style={{height:height+'%'}}/>)}</span></span>
  </span>
  <span className="otc-meta">
   <i className="otc-swatch" style={{background:t.accent}}/>
   <span className="otc-name">{option.name.replace(/ Light$/,'')}</span>
   {current&&<span className="otc-badge" title="In use"><Check size={11} strokeWidth={3} aria-hidden="true"/></span>}
  </span>
 </button>;
}

export default function CustomizeSettingsV2({theme,saving,error,onBack,onChange,onPreview,onPreviewEnd}:{theme:ThemeIdV2;saving:boolean;error:string;onBack:()=>void;onChange:(theme:ThemeIdV2)=>Promise<void>;onPreview:(theme:ThemeIdV2)=>void;onPreviewEnd:()=>void}){
 const [hovered,setHovered]=useState<ThemeIdV2|null>(null);
 const shown=hovered??theme;
 const shownTheme=themeByIdV2(shown);
 // T151: Dark/Light switch. The gallery lists one mode; switching applies the
 // same theme in the other mode.
 const current=themeByIdV2(theme);
 const mode:ThemeModeV2=current.mode;
 const listed=THEMES_V2.filter(option=>option.mode===mode);
 const switchMode=(next:ThemeModeV2)=>{if(next!==mode)void onChange(themeVariantV2(current.base,next));};
 const preview=(id:ThemeIdV2)=>{setHovered(id);onPreview(id);};
 const end=()=>{setHovered(null);onPreviewEnd();};
 // Warm the header logos so the hover swap is instant.
 useEffect(()=>{for(const option of THEMES_V2){const image=new Image();image.src=themeLogoV2(option.id);}},[]);
 return <section className="onece-customize" aria-label="Themes">
  <header className="onece-customize-head">
   <button type="button" onClick={onBack} className="onece-trash-back" aria-label="Back to Settings"><ArrowLeft size={17}/></button>
   <div><h2>Themes</h2><p>Hover to try a theme, click to keep it. Public pages and cover art keep their own colors.</p></div>
   <button type="button" className="onece-theme-reset" disabled={saving||theme==='original'} onClick={()=>void onChange('original')}><RotateCcw size={14} aria-hidden="true"/>Reset to Original</button>
  </header>
  <div className="onece-customize-body">
   <div className="onece-customize-stage">
    <div className="onece-customize-now">
     <strong>{shownTheme.name}</strong>
     <span className={shown===theme?'is-current':''} role="status">{saving?'Saving…':shown===theme?'In use':'Previewing'}</span>
    </div>
    <ThemePreviewV2 theme={shown}/>
   </div>
   <div className="onece-customize-themes">
    <div className="onece-customize-themes-head">
     <h3>All themes <small>{listed.length}</small></h3>
     <div className="onece-theme-mode" role="group" aria-label="Theme mode">
      <button type="button" aria-pressed={mode==='dark'} disabled={saving} onClick={()=>switchMode('dark')}><Moon size={13} aria-hidden="true"/>Dark</button>
      <button type="button" aria-pressed={mode==='light'} disabled={saving} onClick={()=>switchMode('light')}><Sun size={13} aria-hidden="true"/>Light</button>
     </div>
    </div>
    <div className="onece-customize-grid" role="group" aria-label="Site theme" onKeyDown={moveFocusV2}>
     {listed.map(option=><ThemeCardV2 key={option.id} option={option} current={theme===option.id} saving={saving}
      onPreview={()=>preview(option.id)} onPreviewEnd={end} onPick={()=>void onChange(option.id)}/>)}
    </div>
   </div>
  </div>
  {error&&<p className="onece-account-error" role="alert">{error}</p>}
 </section>;
}
