import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

function decodeBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), c => c.charCodeAt(0));
}
function encodeBase64(value: Uint8Array): string {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary);
}
async function encrypt(token: string, keyValue: string) {
  const raw = decodeBase64(keyValue);
  if (raw.length !== 32) throw new Error("invalid_key_length");
  const key = await crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv }, key, new TextEncoder().encode(token),
  ));
  return { alg: "A256GCM", iv: encodeBase64(iv), data: encodeBase64(ciphertext) };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json(405, { error: "Metodo non consentito." });

  const authorization = req.headers.get("Authorization") ?? "";
  const jwt = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!jwt) return json(401, { error: "Devi accedere al tuo account." });

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const encryptionKey = Deno.env.get("VRM_TOKEN_ENCRYPTION_KEY") ?? "";
  if (!supabaseUrl || !anonKey || !serviceKey || !encryptionKey) {
    return json(503, { error: "Il collegamento Victron non è ancora configurato sul server." });
  }

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: `Bearer ${jwt}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: authData, error: authError } = await userClient.auth.getUser(jwt);
  if (authError || !authData.user) return json(401, { error: "Sessione non valida." });

  const { data: entitlement, error: entitlementError } = await userClient
    .from("entitlements")
    .select("plan,status,current_period_end")
    .eq("user_id", authData.user.id)
    .maybeSingle();
  if (entitlementError) return json(500, { error: "Impossibile verificare il piano dell'account." });
  const active = !!entitlement &&
    ["active", "trialing"].includes(entitlement.status) &&
    (!entitlement.current_period_end || new Date(entitlement.current_period_end).getTime() > Date.now());
  if (!active || !["free", "pro"].includes(entitlement.plan)) {
    return json(403, { error: "Il piano dell'account non è attivo." });
  }

  let body: { access_token?: string };
  try { body = await req.json(); } catch { return json(400, { error: "Richiesta non valida." }); }
  const token = (body.access_token ?? "").trim();
  if (token.length < 20 || token.length > 2048 || /[\r\n]/.test(token)) {
    return json(400, { error: "Il Personal Access Token Victron non ha un formato valido." });
  }

  const headers = { "X-Authorization": `Token ${token}`, "Accept": "application/json" };
  let meResponse: Response;
  try {
    meResponse = await fetch("https://vrmapi.victronenergy.com/v2/users/me", {
      headers, signal: AbortSignal.timeout(12000),
    });
  } catch {
    return json(502, { error: "Victron VRM non raggiungibile. Riprova tra poco." });
  }
  if (meResponse.status === 401 || meResponse.status === 403) {
    return json(422, { error: "Victron ha rifiutato il token. Verifica il Personal Access Token." });
  }
  if (meResponse.status === 429) {
    return json(429, { error: "Victron sta limitando le richieste. Riprova più tardi." });
  }
  if (!meResponse.ok) return json(502, { error: "Non è stato possibile verificare l'account Victron." });

  let me: any;
  try { me = await meResponse.json(); } catch { return json(502, { error: "Risposta account Victron non valida." }); }
  const meRecord = me?.records ?? me?.data ?? me;
  const userId = meRecord?.idUser ?? meRecord?.userId ?? meRecord?.id;
  if (userId === undefined || userId === null || !/^\d+$/.test(String(userId))) {
    return json(502, { error: "Victron non ha restituito un ID account riconoscibile." });
  }

  let installationsResponse: Response;
  try {
    installationsResponse = await fetch(
      `https://vrmapi.victronenergy.com/v2/users/${encodeURIComponent(String(userId))}/installations`,
      { headers, signal: AbortSignal.timeout(15000) },
    );
  } catch {
    return json(502, { error: "Non è stato possibile recuperare le installazioni Victron." });
  }
  if (installationsResponse.status === 401 || installationsResponse.status === 403) {
    return json(422, { error: "Il token non consente di leggere le installazioni di questo account." });
  }
  if (installationsResponse.status === 429) {
    return json(429, { error: "Victron sta limitando le richieste. Riprova più tardi." });
  }
  if (!installationsResponse.ok) return json(502, { error: "Errore durante il recupero delle installazioni Victron." });

  let installationPayload: any;
  try { installationPayload = await installationsResponse.json(); } catch {
    return json(502, { error: "Elenco installazioni Victron non valido." });
  }
  const records = Array.isArray(installationPayload?.records) ? installationPayload.records :
    Array.isArray(installationPayload?.data?.records) ? installationPayload.data.records :
    Array.isArray(installationPayload?.data) ? installationPayload.data :
    Array.isArray(installationPayload) ? installationPayload : null;
  if (!records) return json(502, { error: "Formato delle installazioni Victron non riconosciuto." });

  const installations = records.map((site: any) => ({
    id: String(site?.idSite ?? site?.id ?? ""),
    name: String(site?.name ?? site?.title ?? "Installazione Victron"),
  })).filter((site: { id: string }) => /^\d+$/.test(site.id));

  if (installations.length === 0) {
    return json(422, { error: "Non risultano installazioni accessibili con questo account Victron." });
  }

  let encrypted: { alg: string; iv: string; data: string };
  try { encrypted = await encrypt(token, encryptionKey); } catch {
    return json(500, { error: "La chiave di cifratura del server non è valida." });
  }

  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error: saveError } = await admin.from("vrm_connections").upsert({
    user_id: authData.user.id,
    vrm_user_id: String(userId),
    token_ciphertext: JSON.stringify(encrypted),
    encryption_key_version: "v1",
    selected_installation_id: null,
    status: "connected",
    last_verified_at: new Date().toISOString(),
    last_error_code: null,
    updated_at: new Date().toISOString(),
  }, { onConflict: "user_id" });
  if (saveError) return json(500, { error: "Non è stato possibile salvare in sicurezza il collegamento Victron." });

  return json(200, { ok: true, connected: true, installations });
});
