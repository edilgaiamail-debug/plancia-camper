import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const regionHosts: Record<string, string> = {
  eu: "https://openapi.tuyaeu.com",
  us: "https://openapi.tuyaus.com",
  "us-e": "https://openapi-ueaz.tuyaus.com",
  in: "https://openapi.tuyain.com",
  cn: "https://openapi.tuyacn.com",
};
const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (value: string) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
const hmac = async (secret: string, value: string) => {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value))).toUpperCase();
};
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromB64 = (value: string) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
async function encryptSecret(secret: string) {
  const raw = fromB64(Deno.env.get("TUYA_ENCRYPTION_KEY") || "");
  if (raw.length !== 32) throw new Error("Configurazione server incompleta: TUYA_ENCRYPTION_KEY deve essere una chiave Base64 da 32 byte.");
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(secret));
  return { secret_ciphertext: b64(new Uint8Array(encrypted)), secret_iv: b64(iv) };
}
async function decryptSecret(ciphertext: string, ivText: string) {
  const raw = fromB64(Deno.env.get("TUYA_ENCRYPTION_KEY") || "");
  if (raw.length !== 32) throw new Error("Configurazione server incompleta: TUYA_ENCRYPTION_KEY non valida.");
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(ivText) }, key, fromB64(ciphertext));
  return new TextDecoder().decode(plain);
}
async function tuyaRequest(host: string, clientId: string, secret: string, path: string, accessToken?: string) {
  const t = Date.now().toString();
  const nonce = crypto.randomUUID().replaceAll("-", "");
  const body = "";
  const stringToSign = "GET\n" + await sha256(body) + "\n\n" + path;
  const signBase = accessToken
    ? clientId + accessToken + t + nonce + stringToSign
    : clientId + t + nonce + stringToSign;
  const sign = await hmac(secret, signBase);
  const headers: Record<string, string> = {
    client_id: clientId, sign, t, sign_method: "HMAC-SHA256", nonce,
  };
  if (accessToken) headers.access_token = accessToken;
  const response = await fetch(host + path, { method: "GET", headers });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.success === false) {
    const err = new Error(result.msg || result.message || "Errore restituito da Tuya.");
    (err as Error & { code?: string }).code = String(result.code || response.status);
    throw err;
  }
  return result;
}
async function getDevices(host: string, clientId: string, secret: string, uid: string) {
  const tokenResult = await tuyaRequest(host, clientId, secret, "/v1.0/token?grant_type=1");
  const token = tokenResult?.result?.access_token;
  if (!token) throw new Error("Tuya non ha restituito un access token valido.");
  const path = "/v1.0/users/" + encodeURIComponent(uid) + "/devices?page_no=1&page_size=100";
  const listResult = await tuyaRequest(host, clientId, secret, path, token);
  const devices = Array.isArray(listResult?.result) ? listResult.result : (listResult?.result?.list || []);
  return devices.map((d: Record<string, unknown>) => ({
    id: String(d.id || d.dev_id || ""),
    name: String(d.name || d.device_name || "Dispositivo Tuya"),
    category: String(d.category || d.category_name || ""),
    product_name: String(d.product_name || ""),
    online: Boolean(d.online),
    status: Array.isArray(d.status) ? d.status : [],
  })).filter((d: { id: string }) => d.id);
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Metodo non supportato." }, 405);
  try {
    const authHeader = req.headers.get("Authorization") || "";
    const jwt = authHeader.replace(/^Bearer\s+/i, "");
    if (!jwt) return json({ error: "Autenticazione richiesta." }, 401);
    const url = Deno.env.get("SUPABASE_URL")!;
    const anon = Deno.env.get("SUPABASE_ANON_KEY")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const userClient = createClient(url, anon, { global: { headers: { Authorization: "Bearer " + jwt } } });
    const { data: userData, error: userError } = await userClient.auth.getUser(jwt);
    if (userError || !userData.user) return json({ error: "Sessione non valida." }, 401);
    const admin = createClient(url, serviceKey);
    const input = await req.json().catch(() => ({}));
    const action = input.action || "connect";
    if (!["status", "disconnect", "connect", "refresh_devices"].includes(action)) {
      return json({ error: "Azione non riconosciuta." }, 400);
    }
    if (action !== "status" && action !== "disconnect") {
      const { data: entitlement, error: entitlementError } = await admin.from("entitlements").select("plan,status,current_period_end").eq("user_id", userData.user.id).maybeSingle();
      const activePro = !!entitlement && entitlement.plan === "pro" && ["active", "trialing"].includes(entitlement.status) && (!entitlement.current_period_end || new Date(entitlement.current_period_end).getTime() > Date.now());
      if (entitlementError) return json({ error: "Impossibile verificare il piano dell'account." }, 500);
      if (!activePro) return json({ error: "Il collegamento Tuya / Smart Life richiede un piano PRO attivo." }, 403);
    }
    if (action === "status") {
      const { data, error } = await admin.from("tuya_connections")
        .select("client_id,uid,region,status,last_verified_at,last_error_code")
        .eq("user_id", userData.user.id).maybeSingle();
      if (error) return json({ error: "Impossibile leggere il collegamento Tuya." }, 500);
      return json({ connected: !!data && data.status === "connected", connection: data || null });
    }
    if (action === "disconnect") {
      const { error } = await admin.from("tuya_connections").delete().eq("user_id", userData.user.id);
      if (error) throw error;
      return json({ disconnected: true });
    }
    let clientId = String(input.client_id || "").trim();
    let uid = String(input.uid || "").trim();
    let region = String(input.region || "").trim();
    let secret = String(input.client_secret || "");
    if (action === "refresh_devices") {
      const { data, error } = await admin.from("tuya_connections")
        .select("client_id,uid,region,secret_ciphertext,secret_iv")
        .eq("user_id", userData.user.id).single();
      if (error || !data) return json({ error: "Account Tuya non collegato." }, 404);
      clientId = data.client_id; uid = data.uid; region = data.region;
      secret = await decryptSecret(data.secret_ciphertext, data.secret_iv);
    }
    if (!clientId || !uid || !secret || !regionHosts[region]) {
      return json({ error: "Inserisci Client ID, Client Secret, UID e data center corretti." }, 400);
    }
    const devices = await getDevices(regionHosts[region], clientId, secret, uid);
    if (action === "connect") {
      const encrypted = await encryptSecret(secret);
      const { error } = await admin.from("tuya_connections").upsert({
        user_id: userData.user.id, client_id: clientId, uid, region,
        ...encrypted, status: "connected", last_verified_at: new Date().toISOString(),
        last_error_code: null, updated_at: new Date().toISOString(),
      }, { onConflict: "user_id" });
      if (error) throw error;
    } else if (action === "refresh_devices") {
      const { error } = await admin.from("tuya_connections").update({
        status: "connected", last_verified_at: new Date().toISOString(), last_error_code: null,
        updated_at: new Date().toISOString(),
      }).eq("user_id", userData.user.id);
      if (error) return json({ error: "Dispositivi aggiornati, ma non è stato possibile aggiornare lo stato del collegamento." }, 500);
    } else {
      return json({ error: "Azione non riconosciuta." }, 400);
    }
    return json({ connected: true, devices, count: devices.length });
  } catch (error) {
    const code = (error as Error & { code?: string }).code || null;
    return json({ error: (error as Error).message || "Errore di collegamento Tuya.", code }, 400);
  }
});