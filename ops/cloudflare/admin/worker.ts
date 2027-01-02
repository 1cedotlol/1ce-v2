// T241: admin.1ce.lol on Cloudflare: one page and the headers of its vercel.json.
import vercel from '../../../apps/admin/vercel.json' with {type:'json'};
import {createSite} from '../site.ts';

export default createSite(vercel);
