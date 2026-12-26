// T207: Instagram, Facebook and other apps open links in a browser of their
// own that does not save files: a download there ends in nothing, without an
// error. The page recognises it and helps to open the link in the real browser.
type AppV2='Instagram'|'Threads'|'Messenger'|'Facebook'|'TikTok';
export type InAppBrowserV2={
 /** null = an app the page does not know, which may still save files. */
 app:AppV2|null;
 /** Opens the page in the phone's own browser. null = no known way from this app. */
 openUrl:string|null;
 /** Facebook on iPhone only lets a new window out. */
 newWindow:boolean;
};
const apps:readonly (readonly [RegExp,AppV2])[]=[
 [/Barcelona/i,'Threads'],[/Instagram/i,'Instagram'],
 [/FBAN\/Messenger|MessengerForiOS|Orca-Android/i,'Messenger'],[/FBAN|FBAV|IABMV/i,'Facebook'],
 [/musical_ly|BytedanceWebview|TikTok/i,'TikTok']
];

/** `page` is the full https address to open outside. */
export function inAppBrowserV2(agent:string,page:string):InAppBrowserV2|null{
 const ios=/iPhone|iPad|iPod/i.test(agent);
 if(!ios&&!/Android/i.test(agent))return null;
 const app=apps.find(([pattern])=>pattern.test(agent))?.[1]??null;
 // Safari, Chrome and Firefox on iPhone all say Safari; a page inside another app does not.
 if(!app&&(ios?/Safari\//.test(agent):!/; wv\)/.test(agent)))return null;
 return {app,openUrl:page.startsWith('https://')?openUrl(app,ios,page):null,newWindow:ios&&app==='Facebook'};
}
function openUrl(app:AppV2|null,ios:boolean,page:string):string|null{
 if(app==='TikTok')return null;
 if(!ios)return app&&'intent://'+page.slice('https://'.length)+'#Intent;scheme=https;action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;end';
 // Instagram and Threads on iPhone have their own way out; the others accept Safari's address.
 if(app==='Instagram')return 'instagram://extbrowser/?url='+encodeURIComponent(page);
 if(app==='Threads')return 'barcelona://extbrowser/?url='+encodeURIComponent(page);
 return 'x-safari-'+page;
}
