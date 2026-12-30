import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, apikey, content-type, x-client-info","Access-Control-Allow-Methods":"POST, OPTIONS"};
const json=(status:number,body:Record<string,unknown>)=>new Response(JSON.stringify(body),{status,headers:{...cors,"Content-Type":"application/json"}});
function decode(value:string){return Uint8Array.from(atob(value),c=>c.charCodeAt(0));}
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
 const auth=req.headers.get("Authorization")??"";const jwt=auth.startsWith("Bearer ")?auth.slice(7):"";
 if(!jwt)return json(401,{error:"Accesso richiesto."});
 const url=Deno.env.get("SUPABASE_URL")??"",anon=Deno.env.get("SUPABASE_ANON_KEY")??"",service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")??"",keyValue=Deno.env.get("VRM_TOKEN_ENCRYPTION_KEY")??"";
 if(!url||!anon||!service)return json(503,{error:"Servizio non configurato."});
 const userClient=createClient(url,anon,{global:{headers:{Authorization:`Bearer ${jwt}`}},auth:{persistSession:false,autoRefreshToken:false}});
 const {data:authData,error:authError}=await userClient.auth.getUser(jwt);
 if(authError||!authData.user)return json(401,{error:"Sessione non valida."});
 const admin=createClient(url,service,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data:connection,error}=await admin.from("vrm_connections").select("vrm_user_id,status,selected_installation_id,selected_installation_name,last_verified_at,last_sync_at,token_ciphertext").eq("user_id",authData.user.id).maybeSingle();
 if(error)return json(500,{error:"Impossibile leggere lo stato Victron."});
 if(!connection)return json(200,{ok:true,connection:null,installations:[]});
 if(!keyValue)return json(503,{error:"Chiave di cifratura Victron non configurata sul server."});
 let token:string;
 try{token=await decrypt(connection.token_ciphertext,keyValue);}catch{return json(500,{error:"Credenziale Victron non leggibile. Ricollega l'account."});}
 let response:Response;
 try{response=await fetch(`https://vrmapi.victronenergy.com/v2/users/${encodeURIComponent(connection.vrm_user_id)}/installations`,{headers:{"X-Authorization":`Token ${token}`,"Accept":"application/json"},signal:AbortSignal.timeout(15000)});}catch{return json(502,{error:"Victron VRM non raggiungibile. Riprova più tardi."});}
 if(response.status===401||response.status===403){
  await admin.from("vrm_connections").update({status:"reauth_required",last_error_code:"vrm_auth_failed",updated_at:new Date().toISOString()}).eq("user_id",authData.user.id);
  return json(200,{ok:true,connection:{status:"reauth_required",selected_installation_id:connection.selected_installation_id,selected_installation_name:connection.selected_installation_name,last_verified_at:connection.last_verified_at,last_sync_at:connection.last_sync_at},installations:[]});
 }
 if(response.status===429)return json(429,{error:"Victron sta limitando le richieste. Riprova tra poco."});
 if(!response.ok)return json(502,{error:"Non è stato possibile aggiornare l'elenco installazioni Victron."});
 let payload:any;try{payload=await response.json();}catch{return json(502,{error:"Risposta installazioni Victron non valida."});}
 const records=Array.isArray(payload?.records)?payload.records:Array.isArray(payload?.data?.records)?payload.data.records:Array.isArray(payload?.data)?payload.data:Array.isArray(payload)?payload:null;
 if(!records)return json(502,{error:"Formato installazioni Victron non riconosciuto."});
 const installations=records.map((site:any)=>({id:String(site?.idSite??site?.id??""),name:String(site?.name??site?.title??"Installazione Victron")})).filter((site:{id:string})=>/^\\d+$/.test(site.id));
 const safeConnection={status:connection.status,selected_installation_id:connection.selected_installation_id,selected_installation_name:connection.selected_installation_name,last_verified_at:connection.last_verified_at,last_sync_at:connection.last_sync_at};
 return json(200,{ok:true,connection:safeConnection,installations});
});
