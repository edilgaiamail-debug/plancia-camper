import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, apikey, content-type, x-client-info","Access-Control-Allow-Methods":"POST, OPTIONS"};
const json=(status:number,body:Record<string,unknown>)=>new Response(JSON.stringify(body),{status,headers:{...cors,"Content-Type":"application/json"}});
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 if(req.method!=="POST")return json(405,{error:"Metodo non consentito."});
 const authorization=req.headers.get("Authorization")??"";const jwt=authorization.startsWith("Bearer ")?authorization.slice(7):"";
 if(!jwt)return json(401,{error:"Accesso richiesto."});
 const url=Deno.env.get("SUPABASE_URL")??"",anon=Deno.env.get("SUPABASE_ANON_KEY")??"",service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")??"";
 if(!url||!anon||!service)return json(503,{error:"Servizio non configurato."});
 const userClient=createClient(url,anon,{global:{headers:{Authorization:`Bearer ${jwt}`}},auth:{persistSession:false,autoRefreshToken:false}});
 const {data:authData,error:authError}=await userClient.auth.getUser(jwt);
 if(authError||!authData.user)return json(401,{error:"Sessione non valida."});
 const admin=createClient(url,service,{auth:{persistSession:false,autoRefreshToken:false}});
 const {error}=await admin.from("vrm_connections").delete().eq("user_id",authData.user.id);
 if(error)return json(500,{error:"Impossibile rimuovere il collegamento Victron."});
 return json(200,{ok:true,disconnected:true});
});
