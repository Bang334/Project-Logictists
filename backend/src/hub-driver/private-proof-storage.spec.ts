import { ConfigService } from '@nestjs/config';
import { PrivateDriverProofStorage } from './private-proof-storage';

const name = '8f4cf854-025e-49cc-91d6-a70be22830ad.photo';
const storage = () => new PrivateDriverProofStorage(new ConfigService({
  DRIVER_PROOF_SUPABASE_URL:'https://fixture.supabase.co',
  DRIVER_PROOF_SUPABASE_KEY:'sb_secret_test_only',
}));
afterEach(()=>{jest.restoreAllMocks();});

it('rejects incomplete config',()=>{
  expect(()=>new PrivateDriverProofStorage(new ConfigService({
    DRIVER_PROOF_SUPABASE_URL:'https://fixture.supabase.co',DRIVER_PROOF_SUPABASE_KEY:'',
  }))).toThrow('Invalid private');
});
it('does not read or upload content to a public bucket',async()=>{
  const http=jest.spyOn(global,'fetch').mockImplementation(async()=>Response.json({public:true}));
  const client=storage();
  await expect(client.read(name)).rejects.toMatchObject({status:503});
  await expect(client.write(name,Buffer.from('fixture'))).rejects.toMatchObject({status:503});
  expect(http.mock.calls.map(([url])=>String(url))).toEqual(Array(2).fill('https://fixture.supabase.co/storage/v1/bucket/driver-proofs'));
});
it('uploads and reads through the private storage endpoint using the same key',async()=>{
  const bytes=Buffer.from('fixture');
  const http=jest.spyOn(global,'fetch').mockImplementation(async(url,options)=>{
    if(String(url).includes('/bucket/')) return Response.json({public:false});
    if(options?.method==='POST') return Response.json({Key:name,Id:'1'});
    return new Response(bytes);
  });
  const client=storage();
  await client.write(name,bytes);
  expect(await client.read(name)).toEqual(bytes);
  expect(http.mock.calls[1][0]).toBe('https://fixture.supabase.co/storage/v1/object/driver-proofs/'+name);
  expect(http.mock.calls[3][0]).toBe('https://fixture.supabase.co/storage/v1/object/driver-proofs/'+name);
  await expect(client.read('../escape')).rejects.toThrow();
});
