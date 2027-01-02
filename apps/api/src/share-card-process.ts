// T241: draws one share picture and ends: cover on stdin, kind as the argument,
// JPEG on stdout. share-card.ts starts it, so the image library's memory leaves
// with it and a broken cover cannot stop the API.
import {composeCard} from './share-card-image.js';

const kind=process.argv[2];
if(kind!=='beat'&&kind!=='pack')throw Error('Unknown card kind');
const {default:sharp}=await import('sharp');
sharp.cache(false);sharp.concurrency(1);
const parts:Buffer[]=[];
for await(const part of process.stdin)parts.push(part as Buffer);
process.stdout.write(await composeCard(Buffer.concat(parts),kind));
