// T207: which browsers are inside another app, and how to leave each one.
import test from 'node:test';
import assert from 'node:assert/strict';
import {inAppBrowserV2} from '../src/in-app-browser-v2.ts';

const page='https://1ce.lol/shared/'+'T'.repeat(43);
const iphone='Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ';
const android='Mozilla/5.0 (Linux; Android 15; Pixel 9 Build/AP4A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36';
const intent='intent://1ce.lol/shared/'+'T'.repeat(43)+'#Intent;scheme=https;action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;end';

test('real browsers on phones and computers are left alone',()=>{
 for(const agent of [
  iphone+'Version/18.5 Mobile/15E148 Safari/604.1',
  iphone+'CriOS/140.0.0.0 Mobile/15E148 Safari/604.1',
  iphone+'FxiOS/140.0 Mobile/15E148 Safari/605.1.15',
  'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (Android 15; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15',
  ''
 ])assert.equal(inAppBrowserV2(agent,page),null,agent);
});

test('each known app has its own way out',()=>{
 const seen=(agent)=>{const {app,openUrl,newWindow}=inAppBrowserV2(agent,page);return [app,openUrl,newWindow];};
 const encoded=encodeURIComponent(page);
 assert.deepEqual(seen(iphone+'Mobile/22F76 Instagram 390.0.0.28.85 (iPhone16,1; iOS 18_5; en_US; en; scale=3.00; 1179x2556)'),['Instagram','instagram://extbrowser/?url='+encoded,false]);
 assert.deepEqual(seen(iphone+'Mobile/22F76 Barcelona 390.0.0.28.85 (iPhone16,1; iOS 18_5)'),['Threads','barcelona://extbrowser/?url='+encoded,false]);
 assert.deepEqual(seen(iphone+'Mobile/22F76 [FBAN/FBIOS;FBAV/520.0;FBDV/iPhone16,1]'),['Facebook','x-safari-'+page,true]);
 assert.deepEqual(seen(iphone+'Mobile/22F76 [FBAN/MessengerForiOS;FBAV/520.0]'),['Messenger','x-safari-'+page,false]);
 assert.deepEqual(seen(iphone+'Mobile/22F76 musical_ly_40.0.0 BytedanceWebview/d8a21c6'),['TikTok',null,false]);
 assert.deepEqual(seen(android+' Instagram 390.0.0.40.80 Android (35/15; 420dpi; 1080x2424; Google; Pixel 9)'),['Instagram',intent,false]);
 assert.deepEqual(seen(android+' [FB_IAB/FB4A;FBAV/520.0.0.0;]'),['Facebook',intent,false]);
 assert.deepEqual(seen(android+' musical_ly_2024 BytedanceWebview/d8a21c6'),['TikTok',null,false]);
});

test('an unknown app is recognised, without a guess on Android',()=>{
 assert.deepEqual(inAppBrowserV2(iphone+'Mobile/22F76',page),{app:null,openUrl:'x-safari-'+page,newWindow:false});
 assert.deepEqual(inAppBrowserV2(android,page),{app:null,openUrl:null,newWindow:false});
 assert.equal(inAppBrowserV2(android+' Instagram 390',page.replace('https','http')).openUrl,null,'only https addresses are opened outside');
});
