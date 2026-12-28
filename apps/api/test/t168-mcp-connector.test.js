// T168: pure rules of the MCP connector (no database). The full OAuth and tool
// flow runs on PostgreSQL in scripts/t168-mcp-connector.mjs.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
 authorizationServerMetadataV2,mcpBearerChallengeForIssuerV2,mcpIssuerV2,mcpRedirectAllowedV2,
 mcpRedirectDisplayV2,mcpRequestedScopeV2,protectedResourceMetadataV2
} from '../dist/mcp-oauth.js';
import {mcpToolNamesV2} from '../dist/mcp-server.js';

test('only official Claude/ChatGPT/Muse callbacks and loopback /callback are accepted',()=>{
 for(const ok of ['https://claude.ai/api/mcp/auth_callback','https://claude.com/api/mcp/auth_callback',
  'https://chatgpt.com/connector_platform_oauth_redirect','https://chatgpt.com/connector/oauth/abc_123',
  'https://agent.meta.ai/api/hatch/oauth/callback','https://muse.ai/api/hatch/oauth/callback',
  'http://localhost:6274/callback','http://127.0.0.1:33418/callback'])assert.equal(mcpRedirectAllowedV2(ok),true,ok);
 for(const bad of ['https://claude.ai/api/mcp/auth_callback?x=1','https://claude.ai.evil.example/api/mcp/auth_callback',
  'http://claude.ai/api/mcp/auth_callback','https://chatgpt.com/connector/oauth/../x','https://evil.example/callback',
  'https://agent.meta.ai/api/hatch/oauth/callback?x=1','https://muse.ai.evil.example/api/hatch/oauth/callback','https://meta.ai/api/hatch/oauth/callback',
  'http://muse.ai/api/hatch/oauth/callback','https://muse.ai/callback',
  'http://localhost:0/callback','http://localhost:70000/callback','http://localhost:8080/other','http://localhost.evil:80/callback',
  'http://user@localhost:80/callback',' https://claude.ai/api/mcp/auth_callback','',null,42])assert.equal(mcpRedirectAllowedV2(bad),false,String(bad));
 assert.equal(mcpRedirectDisplayV2('https://claude.com/api/mcp/auth_callback').label,'Claude');
 assert.equal(mcpRedirectDisplayV2('https://chatgpt.com/connector_platform_oauth_redirect').label,'ChatGPT');
 assert.deepEqual(mcpRedirectDisplayV2('https://agent.meta.ai/api/hatch/oauth/callback'),{host:'agent.meta.ai',label:'Muse'});
 assert.equal(mcpRedirectDisplayV2('https://muse.ai/api/hatch/oauth/callback').label,'Muse');
 assert.equal(mcpRedirectDisplayV2('http://127.0.0.1:9/callback').label,'127.0.0.1:9');
});

test('a requested scope can only narrow the choice',()=>{
 assert.equal(mcpRequestedScopeV2(undefined),'read_write');
 assert.equal(mcpRequestedScopeV2(''),'read_write');
 assert.equal(mcpRequestedScopeV2('read'),'read');
 assert.equal(mcpRequestedScopeV2('read offline_access'),'read');
 assert.equal(mcpRequestedScopeV2('read read_write'),'read_write');
 assert.equal(mcpRequestedScopeV2('openid profile'),'read_write');
});

test('discovery documents point at this server and require PKCE S256',()=>{
 const issuer=mcpIssuerV2({headers:{host:'api.example','x-forwarded-proto':'https'}});
 assert.equal(issuer,'https://api.example');
 assert.equal(mcpIssuerV2({headers:{host:'bad host/<x>'}}),'http://localhost');
 assert.deepEqual(protectedResourceMetadataV2(issuer).authorization_servers,['https://api.example']);
 assert.equal(protectedResourceMetadataV2(issuer).resource,'https://api.example/mcp');
 const server=authorizationServerMetadataV2(issuer);
 assert.deepEqual(server.code_challenge_methods_supported,['S256']);
 assert.deepEqual(server.grant_types_supported,['authorization_code','refresh_token']);
 assert.equal(mcpBearerChallengeForIssuerV2(issuer),'Bearer resource_metadata="https://api.example/.well-known/oauth-protected-resource"');
 assert.match(mcpBearerChallengeForIssuerV2(issuer,true),/^Bearer error="invalid_token", resource_metadata=/);
 process.env.MCP_PUBLIC_URL='https://mcp.example/';
 try{assert.equal(mcpIssuerV2({headers:{host:'other.example'}}),'https://mcp.example');}
 finally{delete process.env.MCP_PUBLIC_URL;}
});

test('Read only shows 9 read tools; connectors never publish, delete or touch Trash',()=>{
 const read=mcpToolNamesV2('read'),all=mcpToolNamesV2('read_write');
 assert.deepEqual(read,['search','fetch','list_library','list_songs_on_beat','list_pack_tracks','list_shared_with_me','list_link_comments',
  'list_desktop_projects','get_desktop_job']);
 assert.equal(all.length,20);
 assert.deepEqual(all.slice(0,9),read);
 for(const name of all)assert.doesNotMatch(name,/publish|delete|trash|empty/);
 // T215: files for an e-mail need Read and organize, like share links.
 assert.ok(all.includes('create_share_link')&&all.includes('get_mp3_files'));
 // T169: the only upload goes through the 1CE Desktop hidden export, on Read and organize.
 assert.deepEqual(all.filter(name=>/upload|export/.test(name)),['export_and_upload']);
});
