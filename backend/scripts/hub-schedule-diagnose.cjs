const path=require('node:path');
const {PrismaClient}=require('@prisma/client');
require('dotenv').config({path:path.resolve(__dirname,'../.env'),quiet:true});
async function main(){
 const url=new URL(process.env.DATABASE_URL);url.searchParams.set('connect_timeout','8');
 const db=new PrismaClient({datasources:{db:{url:url.toString()}},log:[]});
 try{
  const functions=await db.$queryRaw`SELECT p.proname AS name,l.lanname AS language,pg_get_functiondef(p.oid) AS definition FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_language l ON l.oid=p.prolang WHERE n.nspname='public' AND p.proname IN ('fleet_schedule_lock','fleet_schedule_guard','fleet_driver_window_ok','fleet_reservation_guard') ORDER BY p.proname`;
  const triggers=await db.$queryRaw`SELECT c.relname AS table_name,t.tgname AS trigger_name,p.proname AS function_name FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname IN ('driver_shifts','employee_leave','vehicle_unavailability','resource_reservations') AND NOT t.tgisinternal ORDER BY c.relname,t.tgname`;
  console.log(JSON.stringify({readOnly:true,functions,triggers},null,2));
 }catch(error){console.error(JSON.stringify({error:'SCHEDULE_CATALOG_READ_FAILED',code:error.code??error.errorCode},null,2));process.exitCode=1;}
 finally{await db.$disconnect();}
}
if(require.main===module)main().catch(()=>{console.error('DATABASE_CONFIGURATION_OR_CONNECTION_FAILED');process.exitCode=1;});
