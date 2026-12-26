// Right-click menus have a different number of items for each project and owner,
// so they are placed by their real size instead of a guessed height.
const GAP=8;

/** Moves a fixed menu opened at the point so that all of it stays on screen. */
export function placeMenuV2(menu:HTMLElement|null,x:number,y:number){
 if(!menu)return;
 const fit=(point:number,size:number,screen:number)=>Math.max(GAP,Math.min(point,screen-size-GAP))+'px';
 menu.style.left=fit(x,menu.offsetWidth,window.innerWidth);
 menu.style.top=fit(y,menu.offsetHeight,window.innerHeight);
}

/** A menu taller than the window scrolls inside itself; that scroll must not close it. */
export const scrolledMenuV2=(event:Event)=>event.target instanceof Element&&event.target.closest('[role=menu]')!==null;
