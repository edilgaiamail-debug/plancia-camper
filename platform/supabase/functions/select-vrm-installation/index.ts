import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, apikey, content-type, x-client-info","Access-Control-Allow-Methods":"POST, OPTIONS"};
const json=(status:number,body:Record<string,unknown>)=>new Response(JSON.stringify(body),{status,headers:{...cors,"Content-Type":"application/json"}});
function decode(value:string){return Uint8Array.from(atob(value),c=>c.charCodeAt(0));}
function encode(value:Uint8Array){let s="";for(const b of value)s+=String.fromCharCode(b);return btoa(s);}
async function decrypt(payload:string,keyValue:string){
 const record=JSON.parse(payload);
 if(record?.alg!=="A256GCM"||typeof record.iv!=="string"||typeof record.data!=="string")throw new Error("invalid_ciphertext");
 const raw=decode(keyValue);if(raw.length!==32)throw new Error("invalid_key");
 const key=await crypto.subtle.importKey("raw",raw,{name:"AES-GCM"},false,["decrypt"]);
 const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:decode(record.iv)},key,decode(record.data));
 return new TextDecoder().decode(plain);
}
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 if(req.method!=="POST")return json(405,{error:"Metodo non consentito."});
 const authorization=req.headers.get("Authorization")??"";const jwt=authorization.startsWith("Bearer ")?authorization.slice(7):"";
 if(!jwt)return json(401,{error:"Accesso richiesto."});
 const url=Deno.env.get("SUPABASE_URL")??"",anon=Deno.env.get("SUPABASE_ANON_KEY")??"",service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")??"",keyValue=Deno.env.get("VRM_TOKEN_ENCRYPTION_KEY")??"";
 if(!url||!anon||!service||!keyValue)return json(503,{error:"Collegamento Victron non configurato sul server."});
 const userClient=createClient(url,anon,{global:{headers:{Authorization:`Bearer ${jwt}`}},auth:{persistSession:false,autoRefreshToken:false}});
 const {data:authData,error:authError}=await userClient.auth.getUser(jwt);
 if(authError||!authData.user)return json(401,{error:"Sessione non valida."});
 let body:{installation_id?:string};try{body=await req.json();}catch{return json(400,{error:"Richiesta non valida."});}
 const installationId=(body.installation_id??"").trim();
 if(!/^\d{1,20}$/.test(installationId))return json(400,{error:"ID installazione non valido."});
 const admin=createClient(url,service,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data:connection,error:readError}=await admin.from("vrm_connections").select("vrm_user_id,token_ciphertext,status").eq("user_id",authData.user.id).maybeSingle();
 if(readError)return json(500,{error:"Impossibile leggere il collegamento Victron."});
 if(!connection||connection.status!=="connected")return json(404,{error:"Prima collega il tuo account Victron."});
 let token:string;try{token=await decrypt(connection.token_ciphertext,keyValue);}catch{return json(500,{error:"Impossibile decifrare le credenziali Victron. È necessario ricollegare l'account."});}
 const headers={"X-Authorization":`Token ${token}`,"Accept":"application/json"};
 let response:Response;try{response=await fetch(`https://vrmapi.victronenergy.com/v2/users/${encodeURIComponent(connection.vrm_user_id)}/installations`,{headers,signal:AbortSignal.timeout(15000)});}catch{return json(502,{error:"Victron VRM non raggiungibile."});}
 if(response.status===401||response.status===403){await admin.from("vrm_connections").update({status:"reauth_required",last_error_code:"vrm_auth_failed",updated_at:new Date().toISOString()}).eq("user_id",authData.user.id);return json(401,{error:"Token Victron non più valido. Ricollega l'account."});}
 if(response.status===429)return json(429,{error:"Limite richieste Victron raggiunto. Riprova più tardi."});
 if(!response.ok)return json(502,{error:"Non è stato possibile verificare l'installazione Victron."});
 let payload:any;try{payload=await response.json();}catch{return json(502,{error:"Risposta Victron non valida."});}
 const records=Array.isArray(payload?.records)?payload.records:Array.isArray(payload?.data?.records)?payload.data.records:Array.isArray(payload?.data)?payload.data:Array.isArray(payload)?payload:null;
 if(!records)return json(502,{error:"Formato installazioni non riconosciuto."});
 const site=records.find((item:any)=>String(item?.idSite??item?.id??"")===installationId);
 if(!site)return json(403,{error:"Questa installazione non risulta associata al tuo account Victron."});
 const name=String(site?.name??site?.title??"Installazione Victron").slice(0,160);
 const {error:updateError}=await admin.from("vrm_connections").update({selected_installation_id:Number(installationId),selected_installation_name:name,status:"connected",last_error_code:null,updated_at:new Date().toISOString()}).eq("user_id",authData.user.id);
 if(updateError)return json(500,{error:"Impossibile salvare l'installazione selezionata."});
 return json(200,{ok:true,selected:{id:installationId,name}});
});
