// The one private R2 bucket. A client is reused while the settings stay the same,
// so never destroy() it outside a worker thread, which has its own copy;
// requests share its connection pool instead of opening a new one each time.
import {S3Client} from '@aws-sdk/client-s3';

export type R2Storage={s3:S3Client;bucket:string};
let cached:{settings:string;storage:R2Storage}|null=null;

/** The R2 bucket from the environment, or null when a setting is missing. */
export function r2Storage():R2Storage|null{
 const {R2_ACCOUNT_ID:account,R2_ACCESS_KEY_ID:key,R2_SECRET_ACCESS_KEY:secret,R2_BUCKET_NAME:bucket}=process.env;
 if(!account||!key||!secret||!bucket)return null;
 const settings=JSON.stringify([account,key,secret,bucket]);
 if(cached?.settings!==settings){
  cached={settings,storage:{bucket,s3:new S3Client({region:'auto',endpoint:'https://'+account+'.r2.cloudflarestorage.com',
   credentials:{accessKeyId:key,secretAccessKey:secret},forcePathStyle:true,
   // A file sent to a slow or paused player holds its connection until the end;
   // the default of 50 would let those players block every other R2 request.
   requestHandler:{httpsAgent:{keepAlive:true,maxSockets:500}}})}};
 }
 return cached.storage;
}
