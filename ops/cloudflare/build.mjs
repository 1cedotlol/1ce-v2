// T241: the whole build for Cloudflare, always from the repository's lockfile.
//   VITE_API_URL=... node build.mjs web|admin
// Refuses to build a site that would open but could not talk to the API.
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {PAGES} from './assets.mjs';

// What 1ce.lol and admin.1ce.lol are built with today.
const API='https://api.1ce.lol';

/** Why these build variables would publish a broken site; null when they are fine. */
export function problemWith(env){
 if(env.VITE_API_URL!==API)return 'VITE_API_URL must be '+API+', with nothing after it';
 for(const name of ['VITE_WEB_URL','VITE_ADMIN_URL'])if(env[name]&&!env[name].startsWith('https://'))return name+' must start with https://';
 return null;
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
 const site=process.argv[2],problem=Object.hasOwn(PAGES,site??'')?problemWith(process.env):'Use: node build.mjs web|admin';
 if(problem){console.error(problem);process.exit(1);}
 // With NODE_ENV=production pnpm would skip the tools that make the build.
 const {NODE_ENV,...env}=process.env,here=fileURLToPath(new URL('.',import.meta.url)),root=fileURLToPath(new URL('../..',import.meta.url));
 const run=(command,cwd)=>execFileSync(command,{cwd,env,stdio:'inherit',shell:true});
 run('pnpm install --frozen-lockfile --ignore-scripts',root);
 run('pnpm --filter @1ce/'+site+' build',root);
 run('node assets.mjs '+site,here);
}
