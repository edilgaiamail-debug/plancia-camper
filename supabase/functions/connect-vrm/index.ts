import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, apikey, content-type, x-client-info","Access-Control-Allow-Methods":"POST, OPTIONS"};
const reply=(status:number,body:Record<string,unknown>)=>new Response(JSON.stringify(body),{status,headers:{...cors,"Content-Type":"application/json"}});
const fromB64=(s:string)=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
const toB64=(v:Uint8Array)=>{let s="";for(const b of v)s+=String.fromCharCode(b);return btoa(s);};
async function cryptoKey(raw:Uint8Array,usage:KeyUsage[]){return await crypto.subtle.importKey("raw",raw,"AES-GCM",false,usage);}
async function encrypt(token:string,raw:Uint8Array){const iv=crypto.getRandomValues(new Uint8Array(12));const data=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv},await cryptoKey(raw,["encrypt"]),new TextEncoder().encode(token)));return "v1."+toB64(iv)+"."+toB64(data);}
async function decrypt(value:string,raw:Uint8Array){const [version,iv,data]=value.split(".");if(version!=="v1"||!iv||!data)throw new Error("ciphertext_version");const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:fromB64(iv)},await cryptoKey(raw,["decrypt"]),fromB64(data));return new TextDecoder().decode(plain);}
async function vrmFetch(path:string,token:string){return await fetch("https://vrmapi.victronenergy.com/v2"+path,{headers:{"X-Authorization":"Token "+token,"Accept":"application/json"},signal:AbortSignal.timeout(15000)});}
function normalizeSites(payload:Record<string,unknown>){const data=payload.data as Record<string,unknown>|undefined;const list=Array.isArray(payload.records)?payload.records:Array.isArray(data?.records)?data.records:[];return list.map((entry)=>{const s=entry as Record<string,unknown>;const id=s.idSite??s.id;return{id:id==null?null:String(id),name:typeof s.name==="string"?s.name:typeof s.nameSite==="string"?s.nameSite:"Impianto Victron",accessLevel:s.accessLevel??null};}).filter(s=>s.id&&/^\d+$/.test(s.id));}
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 if(req.method!=="POST")return reply(405,{error:"Metodo non consentito."});
 const auth=req.headers.get("Authorization")??"";const jwt=auth.startsWith("Bearer ")?auth.slice(7):"";
 if(!jwt)return reply(401,{error:"Accedi al tuo account Plancia Camper."});
 const url=Deno.env.get("SUPABASE_URL")??"";const anon=Deno.env.get("SUPABASE_ANON_KEY")??"";const service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")??"";const secret=Deno.env.get("VRM_ENCRYPTION_KEY")??"";
 if(!url||!anon||!service)return reply(503,{error:"Configurazione server Supabase incompleta."});
 if(!secret)return reply(503,{error:"Collegamento sicuro non ancora configurato sul server. Riprova più tardi."});
 let key:Uint8Array;try{key=fromB64(secret);}catch{return reply(503,{error:"Chiave di cifratura server non valida."});}
 if(key.length!==32)return reply(503,{error:"La chiave di cifratura server deve essere di 32 byte in Base64."});
 let body:{action?:string;token?:string;installation_id?:string};try{body=await req.json();}catch{return reply(400,{error:"Richiesta non valida."});}
 const userClient=createClient(url,anon,{global:{headers:{Authorization:"Bearer "+jwt}},auth:{persistSession:false,autoRefreshToken:false}});
 const {data:authData,error:authError}=await userClient.auth.getUser(jwt);if(authError||!authData.user)return reply(401,{error:"Sessione Plancia Camper non valida."});
 const {data:ent,error:entError}=await userClient.from("entitlements").select("plan,status,current_period_end").eq("user_id",authData.user.id).maybeSingle();
 if(entError)return reply(500,{error:"Impossibile verificare il piano dell'account."});
 const active=!!ent&&["active","trialing"].includes(ent.status)&&(!ent.current_period_end||new Date(ent.current_period_end).getTime()>Date.now());
 if(!active||!["free","pro"].includes(ent.plan))return reply(403,{error:"Attiva un piano Plancia Camper per collegare Victron VRM."});
 const admin=createClient(url,service,{auth:{persistSession:false,autoRefreshToken:false}});
 if(body.action==="status"){
   const {data:connection,error}=await admin.from("vrm_connections").select("status,vrm_user_id,selected_installation_id,selected_installation_name,last_verified_at,last_sync_at,last_error_code").eq("user_id",authData.user.id).maybeSingle();
   if(error)return reply(500,{error:"Impossibile leggere lo stato del collegamento Victron."});
   return reply(200,{ok:true,connected:!!connection&&connection.status==="connected",connection:connection?{status:connection.status,vrm_user_id:connection.vrm_user_id,selected_installation_id:connection.selected_installation_id?String(connection.selected_installation_id):null,selected_installation_name:connection.selected_installation_name,last_verified_at:connection.last_verified_at,last_sync_at:connection.last_sync_at,last_error_code:connection.last_error_code}:null});
 }
 let token="";
 if(body.action==="select_installation"){
   const id=typeof body.installation_id==="string"?body.installation_id:"";
   if(!/^\d+$/.test(id))return reply(400,{error:"Impianto VRM non valido."});
   const {data:connection,error:readError}=await admin.from("vrm_connections").select("token_ciphertext,encryption_key_version").eq("user_id",authData.user.id).maybeSingle();
   if(readError||!connection)return reply(404,{error:"Collega prima il tuo account Victron VRM."});
   try{token=await decrypt(connection.token_ciphertext,key);}catch{return reply(500,{error:"Non è stato possibile decifrare il token VRM. Verifica la chiave di cifratura configurata."});}
   const me=await vrmFetch("/users/me",token);if(!me.ok)return reply(me.status===401?401:502,{error:"Verifica Victron non riuscita. Ricollega il token."});
   const user=await me.json();const userId=user.idUser??user.user?.idUser;if(userId==null)return reply(502,{error:"Account VRM non identificato."});
   const sitesResponse=await vrmFetch("/users/"+encodeURIComponent(String(userId))+"/installations?extended=1",token);if(!sitesResponse.ok)return reply(502,{error:"Impossibile verificare gli impianti VRM."});
   const sites=normalizeSites(await sitesResponse.json());const selected=sites.find(s=>s.id===id);if(!selected)return reply(403,{error:"Questo impianto non risulta associato al tuo account Victron."});
   const now=new Date().toISOString();const {error:updateError}=await admin.from("vrm_connections").update({selected_installation_id:Number(id),selected_installation_name:selected.name,status:"connected",last_verified_at:now,last_error_code:null,updated_at:now}).eq("user_id",authData.user.id);
   if(updateError)return reply(500,{error:"Impossibile salvare l'impianto selezionato."});
   return reply(200,{ok:true,connected:true,selected_installation:{id:selected.id,name:selected.name},message:"Impianto Victron selezionato correttamente."});
 }
 token=typeof body.token==="string"?body.token.trim():"";
 if(token.length<20||token.length>512||/[\r\n]/.test(token))return reply(400,{error:"Personal Access Token non valido."});
 let meResponse:Response;try{meResponse=await vrmFetch("/users/me",token);}catch{return reply(502,{error:"Victron VRM non raggiungibile. Controlla la connessione e riprova."});}
 if(meResponse.status===401||meResponse.status===403)return reply(401,{error:"Personal Access Token Victron non valido o revocato."});
 if(!meResponse.ok)return reply(502,{error:"Victron VRM non ha completato la verifica del token."});
 let me:Record<string,unknown>;try{me=await meResponse.json();}catch{return reply(502,{error:"Risposta Victron non leggibile."});}
 const vrmUserId=me.idUser??(me.user as Record<string,unknown>|undefined)?.idUser;
 if(vrmUserId==null||!/^\d+$/.test(String(vrmUserId)))return reply(502,{error:"Victron ha risposto, ma non è stato possibile identificare l'account VRM."});
 let sitesPayload:Record<string,unknown>;try{const response=await vrmFetch("/users/"+encodeURIComponent(String(vrmUserId))+"/installations?extended=1",token);if(!response.ok)return reply(502,{error:"Victron non ha restituito l'elenco degli impianti."});sitesPayload=await response.json();}catch{return reply(502,{error:"Impossibile recuperare gli impianti VRM."});}
 const installations=normalizeSites(sitesPayload);
 if(!installations.length)return reply(200,{ok:true,verified:true,connected:false,vrm_user_id:String(vrmUserId),installations:[],message:"Token verificato, ma non risultano impianti associati a questo account VRM. Nessun collegamento è stato salvato."});
 let ciphertext:string;try{ciphertext=await encrypt(token,key);}catch{return reply(500,{error:"Non è stato possibile proteggere il token sul server."});}
 const now=new Date().toISOString();const {error:saveError}=await admin.from("vrm_connections").upsert({user_id:authData.user.id,vrm_user_id:String(vrmUserId),token_ciphertext:ciphertext,encryption_key_version:"v1",status:"connected",last_verified_at:now,last_error_code:null,updated_at:now},{onConflict:"user_id"});
 if(saveError)return reply(500,{error:"Token verificato, ma non è stato possibile salvare il collegamento in modo sicuro."});
 return reply(200,{ok:true,connected:true,vrm_user_id:String(vrmUserId),installations,message:"Account Victron verificato e token cifrato sul server."});
});