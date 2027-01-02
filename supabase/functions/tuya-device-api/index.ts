import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS"};
const out=(x:unknown,s=200)=>new Response(JSON.stringify(x),{status:s,headers:{...cors,"Content-Type":"application/json"}});
const hosts:Record<string,string>={eu:"https://openapi.tuyaeu.com",us:"https://openapi.tuyaus.com","us-e":"https://openapi-ueaz.tuyaus.com",in:"https://openapi.tuyain.com",cn:"https://openapi.tuyacn.com"};
const enc=new TextEncoder();
const hex=(b:ArrayBuffer)=>Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,"0")).join("");
const b64=(s:string)=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
async function sign(secret:string,value:string){const k=await crypto.subtle.importKey("raw",enc.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);return hex(await crypto.subtle.sign("HMAC",k,enc.encode(value))).toUpperCase();}
async function api(host:string,id:string,secret:string,token:string|undefined,path:string,method="GET",payload?:unknown){
 const t=Date.now().toString(),nonce=crypto.randomUUID().replaceAll("-","");
 const body=payload===undefined?"":JSON.stringify(payload);
 const digest=hex(await crypto.subtle.digest("SHA-256",enc.encode(body)));
 const base=method+"\n"+digest+"\n\n"+path;
 const signature=await sign(secret,(token?id+token:id)+t+nonce+base);
 const headers:Record<string,string>={client_id:id,sign:signature,t,sign_method:"HMAC-SHA256",nonce};
 if(token)headers.access_token=token;
 if(payload!==undefined)headers["Content-Type"]="application/json";
 const res=await fetch(host+path,{method,headers,body:payload===undefined?undefined:body});
 const data=await res.json().catch(()=>({}));
 if(!res.ok||data.success===false)throw new Error(data.msg||"Errore API Tuya "+res.status);
 return data;
}
function validateTuyaValue(spec:Record<string,unknown>,value:unknown):string|null{
 const type=String(spec.type||"");
 let values:Record<string,unknown>={};
 if(typeof spec.values==="string"){try{const parsed=JSON.parse(spec.values);if(parsed&&typeof parsed==="object"&&!Array.isArray(parsed))values=parsed;}catch{return "Schema valori Tuya non leggibile: comando bloccato";}}
 else if(spec.values&&typeof spec.values==="object"&&!Array.isArray(spec.values))values=spec.values as Record<string,unknown>;
 if(type==="Boolean")return typeof value==="boolean"?null:"Il comando richiede un valore booleano";
 if(type==="Enum"){
  if(typeof value!=="string")return "Il comando richiede un valore testuale tra quelli consentiti";
  const range=Array.isArray(values.range)?values.range.map(String):null;
  if(!range)return "Valori Enum non verificabili: comando bloccato";
  return range.includes(value)?null:"Valore Enum non consentito dal dispositivo";
 }
 if(type==="Integer"||type==="Value"){
  if(typeof value!=="number"||!Number.isFinite(value))return "Il comando richiede un numero valido";
  const min=values.min,max=values.max,step=values.step;
  if(typeof min==="number"&&value<min)return "Valore inferiore al minimo consentito";
  if(typeof max==="number"&&value>max)return "Valore superiore al massimo consentito";
  if(typeof step==="number"&&step>0&&typeof min==="number"){
   const n=(value-min)/step;
   if(Math.abs(n-Math.round(n))>1e-8)return "Valore non compatibile con l'incremento consentito";
  }
  return null;
 }
 if(type==="String")return typeof value==="string"?null:"Il comando richiede un testo";
 if(type==="Json")return value!==null&&typeof value==="object"?null:"Il comando richiede un oggetto JSON";
 if(type==="Bitmap")return Number.isInteger(value)&&typeof value==="number"&&value>=0?null:"Il comando richiede un intero Bitmap non negativo";
 return "Tipo di comando Tuya non riconosciuto: invio bloccato";
}
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 if(req.method!=="POST")return out({error:"Metodo non supportato"},405);
 try{
  const jwt=(req.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");
  if(!jwt)return out({error:"Autenticazione richiesta"},401);
  const url=Deno.env.get("SUPABASE_URL")!,anon=Deno.env.get("SUPABASE_ANON_KEY")!,service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const userClient=createClient(url,anon,{global:{headers:{Authorization:"Bearer "+jwt}}});
  const {data:u,error:ue}=await userClient.auth.getUser(jwt);
  if(ue||!u.user)return out({error:"Sessione non valida"},401);
  const admin=createClient(url,service);
  const {data:plan,error:planError}=await admin.from("entitlements").select("plan,status,current_period_end").eq("user_id",u.user.id).maybeSingle();
  if(planError)return out({error:"Impossibile verificare il piano dell'account"},500);
  const activePro=!!plan&&plan.plan==="pro"&&["active","trialing"].includes(plan.status)&&(!plan.current_period_end||new Date(plan.current_period_end).getTime()>Date.now());
  if(!activePro)return out({error:"Funzione disponibile con PRO attivo"},403);
  const input=await req.json();
  const {data:c,error:ce}=await admin.from("tuya_connections").select("*").eq("user_id",u.user.id).single();
  if(ce||!c)return out({error:"Account Tuya non collegato"},404);
  const raw=b64(Deno.env.get("TUYA_ENCRYPTION_KEY")||"");
  if(raw.length!==32)return out({error:"Configurazione server: chiave di cifratura non impostata"},503);
  const key=await crypto.subtle.importKey("raw",raw,"AES-GCM",false,["decrypt"]);
  const secret=new TextDecoder().decode(await crypto.subtle.decrypt({name:"AES-GCM",iv:b64(c.secret_iv)},key,b64(c.secret_ciphertext)));
  const host=hosts[c.region];if(!host)return out({error:"Data center Tuya non valido"},400);
  const tr=await api(host,c.client_id,secret,undefined,"/v1.0/token?grant_type=1");
  const token=tr.result?.access_token;if(!token)throw new Error("Token Tuya non ricevuto");
  const id=String(input.device_id||"");
  if(!id)return out({error:"ID dispositivo mancante"},400);
  const {data:campers,error:campersError}=await admin.from("campers").select("id").eq("owner_id",u.user.id);
  if(campersError)return out({error:"Impossibile verificare i camper dell'account"},500);
  const camperIds=(campers||[]).map((cam:any)=>cam.id);
  if(!camperIds.length)return out({error:"Dispositivo non associato a un tuo camper"},403);
  const {data:dev,error:deviceError}=await admin.from("devices").select("id,camper_id,external_device_id").eq("provider","tuya").eq("external_device_id",id).in("camper_id",camperIds);
  if(deviceError)return out({error:"Impossibile verificare la proprietà del dispositivo"},500);
  if(!dev?.length)return out({error:"Dispositivo non associato a un tuo camper"},403);
  if(input.action==="status"){
   const r=await api(host,c.client_id,secret,token,"/v1.0/iot-03/devices/"+encodeURIComponent(id)+"/status");
   return out({device_id:id,status:r.result||[]});
  }
  if(input.action==="functions"){
   const r=await api(host,c.client_id,secret,token,"/v1.0/iot-03/devices/"+encodeURIComponent(id)+"/functions");
   return out({device_id:id,functions:r.result?.functions||[]});
  }
  if(input.action==="command"){
   const code=String(input.code||"");
   if(!/^[a-zA-Z0-9_]{1,80}$/.test(code))return out({error:"Codice funzione non valido"},400);
   const funcs=await api(host,c.client_id,secret,token,"/v1.0/iot-03/devices/"+encodeURIComponent(id)+"/functions");
   const allowed=funcs.result?.functions||[];
   const spec=allowed.find((f:any)=>f.code===code);
   if(!spec)return out({error:"Questo comando non è supportato dal dispositivo"},400);
   const validationError=validateTuyaValue(spec as Record<string,unknown>,input.value);
   if(validationError)return out({error:validationError},400);
   const r=await api(host,c.client_id,secret,token,"/v1.0/iot-03/devices/"+encodeURIComponent(id)+"/commands","POST",{commands:[{code,value:input.value}]});
   if(r.result!==true)return out({error:"Tuya non ha confermato il comando"},502);
   return out({sent:true,device_id:id,code});
  }
  return out({error:"Azione non riconosciuta"},400);
 }catch(e){return out({error:e instanceof Error?e.message:"Errore Tuya"},400);}
});