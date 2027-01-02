import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS"};
const out=(v:unknown,s=200)=>new Response(JSON.stringify(v),{status:s,headers:{...cors,"Content-Type":"application/json"}});
const hosts:Record<string,string>={eu:"https://openapi.tuyaeu.com",us:"https://openapi.tuyaus.com","us-e":"https://openapi-ueaz.tuyaus.com",in:"https://openapi.tuyain.com",cn:"https://openapi.tuyacn.com"};
const enc=new TextEncoder();
const hex=(b:ArrayBuffer)=>Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,"0")).join("");
const b64=(s:string)=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
async function sign(secret:string,value:string){const k=await crypto.subtle.importKey("raw",enc.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);return hex(await crypto.subtle.sign("HMAC",k,enc.encode(value))).toUpperCase();}
async function api(host:string,id:string,secret:string,token:string|undefined,path:string){const t=Date.now().toString(),nonce=crypto.randomUUID().replaceAll("-","");const digest=hex(await crypto.subtle.digest("SHA-256",enc.encode("")));const base="GET\n"+digest+"\n\n"+path;const signature=await sign(secret,(token?id+token:id)+t+nonce+base);const headers:Record<string,string>={client_id:id,sign:signature,t,sign_method:"HMAC-SHA256",nonce};if(token)headers.access_token=token;const res=await fetch(host+path,{headers});const data=await res.json().catch(()=>({}));if(!res.ok||data.success===false)throw new Error(data.msg||"Errore API Tuya "+res.status);return data;}
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 if(req.method!=="POST")return out({error:"Metodo non supportato"},405);
 try{
  const jwt=(req.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");if(!jwt)return out({error:"Autenticazione richiesta"},401);
  const url=Deno.env.get("SUPABASE_URL")!,anon=Deno.env.get("SUPABASE_ANON_KEY")!,service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const userClient=createClient(url,anon,{global:{headers:{Authorization:"Bearer "+jwt}}});
  const {data:u,error:ue}=await userClient.auth.getUser(jwt);if(ue||!u.user)return out({error:"Sessione non valida"},401);
  const admin=createClient(url,service);
  const {data:plan,error:planError}=await admin.from("entitlements").select("plan,status,current_period_end").eq("user_id",u.user.id).maybeSingle();
  if(planError)return out({error:"Impossibile verificare il piano dell'account"},500);
  const activePro=!!plan&&plan.plan==="pro"&&["active","trialing"].includes(plan.status)&&(!plan.current_period_end||new Date(plan.current_period_end).getTime()>Date.now());
  if(!activePro)return out({error:"Funzione disponibile con PRO attivo"},403);
  const {data:c,error:ce}=await admin.from("tuya_connections").select("*").eq("user_id",u.user.id).single();
  if(ce||!c)return out({error:"Account Tuya non collegato"},404);
  const raw=b64(Deno.env.get("TUYA_ENCRYPTION_KEY")||"");if(raw.length!==32)return out({error:"Configurazione server: chiave di cifratura non impostata"},503);
  const key=await crypto.subtle.importKey("raw",raw,"AES-GCM",false,["decrypt"]);
  const secret=new TextDecoder().decode(await crypto.subtle.decrypt({name:"AES-GCM",iv:b64(c.secret_iv)},key,b64(c.secret_ciphertext)));
  const host=hosts[c.region];if(!host)return out({error:"Data center Tuya non valido"},400);
  const tr=await api(host,c.client_id,secret,undefined,"/v1.0/token?grant_type=1");const token=tr.result?.access_token;if(!token)throw new Error("Token Tuya non ricevuto");
  const {data:campers,error:camperError}=await admin.from("campers").select("id").eq("owner_id",u.user.id);if(camperError)throw camperError;
  const ids=(campers||[]).map((x:any)=>x.id);if(!ids.length)return out({synced:0,devices:0,message:"Nessun camper associato"});
  const {data:devices,error:deviceError}=await admin.from("devices").select("id,external_device_id,name,camper_id").eq("provider","tuya").in("camper_id",ids).not("external_device_id","is",null);
  if(deviceError)throw deviceError;if(!devices?.length)return out({synced:0,devices:0,message:"Nessun dispositivo Tuya associato ai tuoi camper"});
  let synced=0;const failures:string[]=[];
  for(const d of devices){
   try{
    const r=await api(host,c.client_id,secret,token,"/v1.0/iot-03/devices/"+encodeURIComponent(d.external_device_id)+"/status");
    const rows=Array.isArray(r.result)?r.result:[];
    const now=new Date().toISOString();
    const records=rows.filter((x:any)=>typeof x.code==="string"&&/^[a-zA-Z0-9_]{1,80}$/.test(x.code)).map((x:any)=>{
      const numeric=typeof x.value==="number"&&Number.isFinite(x.value);
      const textValue=typeof x.value==="boolean"?(x.value?"true":"false"):typeof x.value==="string"?x.value:(!numeric?JSON.stringify(x.value):null);
      return {device_id:d.id,metric:"tuya_"+x.code,value_numeric:numeric?x.value:null,value_text:textValue,unit:"raw",recorded_at:now,metadata:{source:"tuya_cloud",is_demo:false,raw_code:x.code,raw_value:x.value,interpretation:"raw_unscaled"}};
    });
    if(records.length){const {error}=await admin.from("telemetry").insert(records);if(error)throw error;synced+=records.length;}
    const {error:deviceUpdateError}=await admin.from("devices").update({status:"online",last_seen_at:now,updated_at:now}).eq("id",d.id);
    if(deviceUpdateError)throw new Error("Impossibile aggiornare lo stato del dispositivo: "+deviceUpdateError.message);
   }catch(e){failures.push(d.name+": "+(e instanceof Error?e.message:"errore"));}
  }
  const {error:connectionUpdateError}=await admin.from("tuya_connections").update({last_verified_at:new Date().toISOString(),last_error_code:failures.length?"partial_sync":null,updated_at:new Date().toISOString()}).eq("user_id",u.user.id);
  if(connectionUpdateError)failures.push("Aggiornamento stato connessione: "+connectionUpdateError.message);
  return out({devices:devices.length,synced,failures,partial:failures.length>0});
 }catch(e){return out({error:e instanceof Error?e.message:"Errore sincronizzazione Tuya"},400);}
});