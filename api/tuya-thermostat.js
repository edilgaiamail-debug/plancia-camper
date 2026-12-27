const crypto = require('crypto');

const DEVICE_ID = 'bf0cf14a4aa524ce5d0atm';
const BASE_URL = process.env.TUYA_REGION || 'https://openapi.tuyaeu.com';
let cachedToken = null;
let tokenExpiresAt = 0;

function sign(secret, value) {
  return crypto.createHmac('sha256', secret).update(value).digest('hex').toUpperCase();
}
function sha256(value) {
  return crypto.createHash('sha256').update(value || '').digest('hex');
}
async function tuyaRequest(method, path, accessToken) {
  const clientId = process.env.TUYA_ACCESS_ID;
  const secret = process.env.TUYA_ACCESS_SECRET;
  const timestamp = Date.now().toString();
  const nonce = crypto.randomUUID();
  const stringToSign = method + '\n' + sha256('') + '\n\n' + path;
  const signText = clientId + (accessToken || '') + timestamp + nonce + stringToSign;
  const headers = {
    client_id: clientId,
    sign: sign(secret, signText),
    sign_method: 'HMAC-SHA256',
    t: timestamp,
    nonce,
    'Content-Type': 'application/json'
  };
  if (accessToken) headers.access_token = accessToken;
  const response = await fetch(BASE_URL + path, { method, headers });
  const data = await response.json();
  if (!response.ok || !data.success) throw new Error(data.msg || 'Errore nella comunicazione Tuya');
  return data;
}
async function getToken() {
  if (cachedToken && Date.now() < tokenExpiresAt) return cachedToken;
  const data = await tuyaRequest('GET', '/v1.0/token?grant_type=1');
  cachedToken = data.result.access_token;
  tokenExpiresAt = Date.now() + Math.max(60, data.result.expire_time - 120) * 1000;
  return cachedToken;
}

module.exports = async function (req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Metodo non consentito' });
  const expectedKey = process.env.PLANCIA_API_KEY;
  const providedKey = req.headers && req.headers['x-plancia-key'];
  if (!expectedKey) return res.status(503).json({ error: 'Manca PLANCIA_API_KEY nelle variabili Vercel' });
  if (typeof providedKey !== 'string' ||
      Buffer.byteLength(providedKey) !== Buffer.byteLength(expectedKey) ||
      !crypto.timingSafeEqual(Buffer.from(providedKey), Buffer.from(expectedKey))) {
    return res.status(401).json({ error: 'Codice di accesso non valido' });
  }
  if (!process.env.TUYA_ACCESS_ID || !process.env.TUYA_ACCESS_SECRET) {
    return res.status(503).json({ error: 'Configurazione Tuya non completata su Vercel' });
  }
  try {
    const token = await getToken();
    const path = '/v1.0/iot-03/devices/' + encodeURIComponent(DEVICE_ID) + '/status';
    const status = await tuyaRequest('GET', path, token);
    return res.status(200).json({ device: 'temperaturaCellulaBoiler', status: status.result || [] });
  } catch (error) {
    return res.status(502).json({ error: error.message || 'Errore Tuya' });
  }
};
