// T221: who reaches the user's dashboard and what its filters accept. The
// numbers and the isolation between accounts run on a real PostgreSQL in
// scripts/t221-user-dashboard.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {apiKeyRefusalV2} from '../dist/api-keys.js';
import {desktopRouteAllowedV2} from '../dist/desktop-login.js';
import {handleUserDashboardV2,parseActivityQueryV2} from '../dist/user-dashboard.js';

const project='bbf80bde-7b6a-4b18-8b1f-4e52eb98f776';
const parse=query=>parseActivityQueryV2(new URLSearchParams(query));
const noDatabase={async query(){throw Error('no query expected');}};
async function ask(url,{method='GET',user={id:7}}={}){
 const res={status:0,writeHead(status){this.status=status;},end(body){this.body=JSON.parse(body);}};
 const handled=await handleUserDashboardV2({url,method,headers:{}},res,url.split('?')[0],noDatabase,async()=>user);
 return {handled,status:res.status,body:res.body};
}

test('only a browser session reaches the dashboard: no API key, no 1CE Desktop token',()=>{
 for(const path of ['/api/dashboard','/api/dashboard/activity','/api/dashboard/activity/1']){
  assert.ok(apiKeyRefusalV2('GET',path,'read'),path);assert.ok(apiKeyRefusalV2('GET',path,'write'),path);
  assert.equal(desktopRouteAllowedV2('GET',path),false,path);
 }
});

test('refusals never read the database',async()=>{
 assert.equal((await ask('/api/dashboards')).handled,false);
 for(const url of ['/api/dashboard','/api/dashboard/activity','/api/dashboard/activity/1','/api/dashboard/x'])assert.equal((await ask(url,{user:null})).status,401,url);
 assert.equal((await ask('/api/dashboard',{method:'DELETE'})).status,405);
 assert.equal((await ask('/api/dashboard?days=14')).status,400);
 assert.equal((await ask('/api/dashboard/activity?limit=0')).status,400);
 for(const id of ['0','x','beta-3','9'.repeat(19)])assert.deepEqual(await ask('/api/dashboard/activity/'+id),{handled:true,status:404,body:{error:'Activity not found'}},id);
});

test('activity filters',()=>{
 const none={type:null,kind:null,projectId:null,before:null,limit:20};
 assert.deepEqual(parse(''),none);assert.deepEqual(parse('type=&kind=&projectId=&cursor=&limit='),none);
 assert.deepEqual(parse(`type=play&kind=pack&projectId=${project.toUpperCase()}&cursor=1798700000123456.42&limit=50`),
  {type:'play',kind:'pack',projectId:project,before:['1798700000123456','42'],limit:50});
 for(const query of ['type=beta-request','kind=folder','projectId='+project,'kind=beat&projectId=7','limit=0','limit=51','limit=1e1','cursor=42','cursor=-1.4','cursor=1.4;'])
  assert.equal(typeof parse(query),'string',query);
});
