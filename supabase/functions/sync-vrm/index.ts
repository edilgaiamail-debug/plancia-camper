import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, apikey, content-type, x-client-info","Access-Control-Allow-Methods":"POST, OPTIONS"};
const reply=(status:number,body:Record<string,unknown>)=>new Response(JSON.stringify(body),{status,headers:{...cors,"Content-Type":"application/json"}});
const fromB64=(s:string)=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
async function decrypt(value:string,raw:Uint8Array){
  const [version,iv,data]=value.split(".");
  if(version!=="v1"||!iv||!data)throw new Error("ciphertext_version");
  const key=await crypto.subtle.importKey("raw",raw,"AES-GCM",false,["decrypt"]);
  const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:fromB64(iv)},key,fromB64(data));
  return new TextDecoder().decode(plain);
}
async function vrmStats(installationId:string,token:string,type:string){
  const url=new URL("https://vrmapi.victronenergy.com/v2/installations/"+encodeURIComponent(installationId)+"/stats");
  url.searchParams.set("type",type);
  url.searchParams.set("interval","15mins");
  const response=await fetch(url,{headers:{"X-Authorization":"Token "+token,"Accept":"application/json"},signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw new Error(response.status===429?"vrm_rate_limit":"vrm_stats_"+response.status);
  const payload=await response.json();
  if(payload?.success===false)throw new Error("vrm_stats_rejected");
  return payload;
}
function latestValue(payload:Record<string,unknown>,codes:string[]){
  const records=(payload.records&&typeof payload.records==="object"?payload.records:{}) as Record<string,unknown>;
  for(const code of codes){
    const series=records[code];
    if(Array.isArray(series)&&series.length){
      const samples=series.filter(x=>Array.isArray(x)&&x.length>=2&&Number.isFinite(Number(x[1])));
      if(samples.length){
        const sample=samples[samples.length-1] as unknown[];
        return {value:Number(sample[1]),timestamp:Number(sample[0])>0?new Date(Number(sample[0])).toISOString():new Date().toISOString(),code};
      }
    }
    const totals=(payload.totals&&typeof payload.totals==="object"?payload.totals:{}) as Record<string,unknown>;
    if(totals[code]!==undefined&&totals[code]!==null&&Number.isFinite(Number(totals[code]))){
      return {value:Number(totals[code]),timestamp:new Date().toISOString(),code};
    }
  }
  return null;
}
Deno.serve(async(req:Request)=>{
  if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
  if(req.method!=="POST")return reply(405,{error:"Metodo non consentito."});
  const auth=req.headers.get("Authorization")??"";
  const jwt=auth.startsWith("Bearer ")?auth.slice(7):"";
  if(!jwt)return reply(401,{error:"Accedi al tuo account Plancia Camper."});
  const url=Deno.env.get("SUPABASE_URL")??"",anon=Deno.env.get("SUPABASE_ANON_KEY")??"",service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")??"",secret=Deno.env.get("VRM_ENCRYPTION_KEY")??"";
  if(!url||!anon||!service||!secret)return reply(503,{error:"Configurazione server non completa."});
  let key:Uint8Array;
  try{key=fromB64(secret);}catch{return reply(503,{error:"Chiave di cifratura server non valida."});}
  if(key.length!==32)return reply(503,{error:"Chiave di cifratura server non valida."});
  const userClient=createClient(url,anon,{global:{headers:{Authorization:"Bearer "+jwt}},auth:{persistSession:false,autoRefreshToken:false}});
  const {data:authData,error:authError}=await userClient.auth.getUser(jwt);
  if(authError||!authData.user)return reply(401,{error:"Sessione Plancia Camper non valida."});
  const {data:ent,error:entError}=await userClient.from("entitlements").select("plan,status,current_period_end").eq("user_id",authData.user.id).maybeSingle();
  if(entError)return reply(500,{error:"Impossibile verificare il piano."});
  if(!ent||!["active","trialing"].includes(ent.status)|| (ent.current_period_end&&new Date(ent.current_period_end).getTime()<=Date.now()))return reply(403,{error:"Piano Plancia Camper non attivo."});
  const admin=createClient(url,service,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data:connection,error:connectionError}=await admin.from("vrm_connections").select("token_ciphertext,selected_installation_id,selected_installation_name,last_sync_at,status").eq("user_id",authData.user.id).maybeSingle();
  if(connectionError)return reply(500,{error:"Impossibile leggere il collegamento Victron."});
  if(!connection||connection.status!=="connected"||!connection.selected_installation_id)return reply(409,{error:"Collega Victron e seleziona prima un impianto."});
  if(connection.last_sync_at&&Date.now()-new Date(connection.last_sync_at).getTime()<30000)return reply(429,{error:"Sincronizzazione appena eseguita. Attendi almeno 30 secondi."});
  let token:string;
  try{token=await decrypt(connection.token_ciphertext,key);}catch{return reply(500,{error:"Token Victron non decifrabile. Ricollega l'account Victron."});}
  let live:Record<string,unknown>,extra:Record<string,unknown>;
  try{
    [live,extra]=await Promise.all([
      vrmStats(String(connection.selected_installation_id),token,"live_feed"),
      vrmStats(String(connection.selected_installation_id),token,"live_feed_extra")
    ]);
  }catch(err){
    const reason=err instanceof Error?err.message:"vrm_unavailable";
    await admin.from("vrm_connections").update({last_error_code:reason,updated_at:new Date().toISOString()}).eq("user_id",authData.user.id);
    return reply(reason==="vrm_rate_limit"?429:502,{error:reason==="vrm_rate_limit"?"Victron ha applicato un limite temporaneo. Riprova più tardi.":"Non è stato possibile leggere i dati dell'impianto Victron.",code:reason});
  }
  const metrics=[
    {metric:"state_of_charge",unit:"%",sample:latestValue(extra,["bs"])??latestValue(live,["bs"])},
    {metric:"voltage",unit:"V",sample:latestValue(live,["bv"])??latestValue(extra,["bv"])},
    {metric:"solar_power",unit:"W",sample:latestValue(live,["Pdc"])??latestValue(extra,["Pdc"])}
  ].filter(x=>x.sample!==null) as {metric:string;unit:string;sample:{value:number;timestamp:string;code:string}}[];
  if(!metrics.length){
    await admin.from("vrm_connections").update({last_sync_at:new Date().toISOString(),last_error_code:"no_supported_metrics",updated_at:new Date().toISOString()}).eq("user_id",authData.user.id);
    return reply(200,{ok:true,synced:0,installation:connection.selected_installation_name,message:"VRM risponde, ma non ha restituito letture supportate per questo impianto."});
  }
  const {data:campers,error:camperError}=await admin.from("campers").select("id").eq("owner_id",authData.user.id).order("created_at",{ascending:true}).limit(1);
  if(camperError)return reply(500,{error:"Impossibile trovare il camper da associare ai dati Victron."});
  if(!campers?.length)return reply(409,{error:"Crea prima un camper nel tuo account, poi sincronizza Victron."});
  const camperId=campers[0].id,externalId="vrm:"+String(connection.selected_installation_id);
  let {data:device,error:deviceError}=await admin.from("devices").select("id").eq("camper_id",camperId).eq("provider","victron/vrm").eq("external_device_id",externalId).maybeSingle();
  if(deviceError)return reply(500,{error:"Impossibile verificare il dispositivo Victron."});
  if(!device){
    const inserted=await admin.from("devices").insert({camper_id:camperId,name:connection.selected_installation_name||"Victron VRM",category:"battery",provider:"victron/vrm",external_device_id:externalId,status:"online",demo_mode:false,capabilities:{metrics:["state_of_charge","voltage","solar_power"],source:"victron_vrm"}}).select("id").single();
    if(inserted.error)return reply(500,{error:"Impossibile creare il dispositivo Victron nel camper."});
    device=inserted.data;
  }
  const rows=metrics.map(x=>({device_id:device!.id,metric:x.metric,value_numeric:x.sample.value,value_text:null,unit:x.unit,recorded_at:x.sample.timestamp,metadata:{source:"victron_vrm",attribute_code:x.sample.code,installation_id:String(connection.selected_installation_id),is_demo:false}}));
  const {error:insertError}=await admin.from("telemetry").insert(rows);
  if(insertError)return reply(500,{error:"Letture VRM ricevute, ma non è stato possibile salvarle nella telemetria."});
  const now=new Date().toISOString();
  const {error:deviceUpdateError}=await admin.from("devices").update({status:"online",last_seen_at:now,updated_at:now}).eq("id",device.id);
  if(deviceUpdateError)return reply(500,{error:"Letture salvate, ma non è stato possibile aggiornare lo stato del dispositivo."});
  const {error:connectionUpdateError}=await admin.from("vrm_connections").update({last_sync_at:now,last_error_code:null,updated_at:now}).eq("user_id",authData.user.id);
  if(connectionUpdateError)return reply(500,{error:"Letture salvate, ma non è stato possibile aggiornare lo stato della sincronizzazione."});
  return reply(200,{ok:true,synced:metrics.length,metrics:metrics.map(x=>({metric:x.metric,value:x.sample.value,unit:x.unit})),installation:connection.selected_installation_name,message:"Letture Victron sincronizzate."});
});