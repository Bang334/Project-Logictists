// From backend/ or via node stdin in the API container. Never delete or overwrite an object.
const { createRequire } = require('node:module');
const { resolve, join } = require('node:path');
const { readFile } = require('node:fs/promises');
const load = createRequire(resolve('package.json'));
const { PrismaClient } = load('@prisma/client');
const { StorageClient } = load('@supabase/storage-js');
const { verifyPhoto } = load('./dist/src/hub-driver/photo-validation');
const { maxDriverPhotoBytes } = load('./dist/src/hub-driver/driver.dto');
const db = new PrismaClient();

async function sync() {
  const { DRIVER_PROOF_SUPABASE_URL:url, DRIVER_PROOF_SUPABASE_KEY:key, DRIVER_PROOF_STORAGE_ROOT:root } = process.env;
  if (!root || !key || !/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url || '')) throw Error('Configuration required');
  const client = new StorageClient(url+'/storage/v1',{apikey:key,
    ...(key.startsWith('sb_secret_') ? {} : {Authorization:'Bearer '+key})},
    (input, init)=>fetch(input,{...init,redirect:'error',signal:AbortSignal.timeout(15000)}));
  const name='driver-proofs';
  const bucket=client.from(name);
  const apply=process.argv.includes('--apply');
  const summary={apply,verified:0,localOnly:0,unavailable:0};
  let cursor;
  while(true) {
    const page=await db.driverPackageProof.findMany({where:{uploadStatus:'UPLOADED',id:{gt:cursor}},
      orderBy:{id:'asc'},take:50,select:{id:true,storageKey:true,mediaType:true,sizeBytes:true,sha256:true}});
    if(!page.length) break;
    for(const row of page) {
      cursor=row.id;
      const path=row.storageKey;
      if(!/^[0-9a-f-]{36}\.photo$/.test(path)) throw Error('Invalid object');
      const meta=await client.getBucket(name);
      if(meta.error || meta.data.public!==false) throw Error('Private bucket required');
      const check=bytes=>verifyPhoto(bytes,{size:row.sizeBytes,mime:row.mediaType,sha256:row.sha256},maxDriverPhotoBytes);
      let remote=await bucket.download(path);
      if(remote.error) {
        let bytes;
        try {bytes=await readFile(join(root,path));} catch(e) {
          if(e.code!=='ENOENT') throw e;
          summary.unavailable++;continue;
        }
        check(bytes);
        if(!apply){summary.localOnly++;continue;}
        const upload=await bucket.upload(path,bytes,{contentType:row.mediaType,cacheControl:'0',upsert:false});
        if(upload.error) throw Error('Upload failed');
        remote=await bucket.download(path);
      }
      if(remote.error) throw Error('Verification failed');
      check(Buffer.from(await remote.data.arrayBuffer()));
      summary.verified++;
    }
  }
  console.log(summary);
  if(summary.unavailable) process.exitCode=2;
}
sync().catch(()=>{console.error('Sync stopped. Check configuration, bucket permissions and file integrity.'); process.exitCode=1;})
  .finally(()=>db.$disconnect());
