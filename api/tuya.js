const crypto = require('crypto');

const DEVICES = {
  boiler: 'bfcf9a69a38597aaf232hf',
  victron2412: 'bf4a3cf7d5d477bd85adsh',
  victron1210: 'bfc6372e9bfda12bfdljmy',
  mains220: 'bffbadfe4184f1329cvl1x',
  fossibot: 'bf8534e43c38b540a6un48',
  fridge: 'bf37835896b90a05a2vz8o'
};

const BASE_URL = process.env.TUYA_REGION || 'https://openapi.tuyaeu.com';
let cachedToken = null;
let tokenExpiresAt = 0;

function sign(secret, value) {
  return crypto.createHmac('sha256', secret).update(value).digest('hex').toUpperCase();
}

function sha256(value) {
  return crypto.createHash('sha256').update(value || '').digest('hex');
}

async function tuyaRequest(method, path, body, accessToken) {
  const clientId = process.env.TUYA_ACCESS_ID;
  const secret = process.env.TUYA_ACCESS_SECRET;
  const timestamp = Date.now().toString();
  const nonce = crypto.randomUUID();
  const bodyText = body ? JSON.stringify(body) : '';
  const stringToSign = method + '\n' + sha256(bodyText) + '\n\n' + path;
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

  const response = await fetch(BASE_URL + path, {
    method,
    headers,
    body: bodyText || undefined
  });
  const data = await response.json();
  if (!response.ok || !data.success) {
    throw new Error(data.msg || 'Errore nella comunicazione Tuya');
  }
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
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Metodo non consentito' });
  }

  const expectedKey = process.env.PLANCIA_API_KEY;
  const providedKey = req.headers && req.headers['x-plancia-key'];
  if (!expectedKey) {
    return res.status(503).json({ error: 'Manca PLANCIA_API_KEY nelle variabili Vercel' });
  }
  if (typeof providedKey !== 'string' ||
      Buffer.byteLength(providedKey) !== Buffer.byteLength(expectedKey) ||
      !crypto.timingSafeEqual(Buffer.from(providedKey), Buffer.from(expectedKey))) {
    return res.status(401).json({ error: 'Codice di accesso non valido' });
  }

  const required = ['TUYA_ACCESS_ID', 'TUYA_ACCESS_SECRET'];
  if (required.some((key) => !process.env[key])) {
    return res.status(503).json({ error: 'Configurazione Tuya non completata su Vercel' });
  }

  let deviceName;
  let turnOn;
  if (req.method === 'GET') {
    deviceName = req.query && req.query.device;
  } else {
    deviceName = req.body && req.body.device;
    turnOn = req.body && req.body.on;
    if (typeof turnOn !== 'boolean') {
      return res.status(400).json({ error: 'Il comando on deve essere true oppure false' });
    }
  }

  if (!Object.prototype.hasOwnProperty.call(DEVICES, deviceName)) {
    return res.status(400).json({ error: 'Dispositivo non riconosciuto' });
  }

  let codes;
  try {
    codes = JSON.parse(process.env.TUYA_SWITCH_CODES || '{}');
  } catch (_) {
    return res.status(503).json({ error: 'TUYA_SWITCH_CODES non è un JSON valido' });
  }
  const deviceId = DEVICES[deviceName];
  if (!deviceId) {
    return res.status(503).json({ error: 'Manca l’ID Tuya per questo dispositivo' });
  }

  try {
    const requestStarted = Date.now();
    const tokenStarted = Date.now();
    const token = await getToken();
    console.log('[Tuya timing]', deviceName, 'token_ms=' + (Date.now() - tokenStarted));
    if (req.method === 'POST') {
      const commandPath = '/v1.0/iot-03/devices/' + encodeURIComponent(deviceId) + '/commands';
      const commandStarted = Date.now();
      await tuyaRequest('POST', commandPath, {
        commands: [{ code: (codes[deviceName] || 'switch_1'), value: turnOn }]
      }, token);
      console.log('[Tuya timing]', deviceName, 'command_ms=' + (Date.now() - commandStarted), 'total_before_status_ms=' + (Date.now() - requestStarted));
    }
    const statusStarted = Date.now();
    const statusPath = '/v1.0/iot-03/devices/' + encodeURIComponent(deviceId) + '/status';
    const status = await tuyaRequest('GET', statusPath, null, token);
    console.log('[Tuya timing]', deviceName, 'status_ms=' + (Date.now() - statusStarted), 'total_ms=' + (Date.now() - requestStarted));
    const code = codes[deviceName] || 'switch_1';
    const item = (status.result || []).find((entry) => entry.code === code) || (status.result || []).find((entry) => /^switch(_\d+)?$/.test(entry.code));
    return res.status(200).json({ device: deviceName, on: item ? item.value === true || item.value === 'true' : null, status: status.result });
  } catch (error) {
    return res.status(502).json({ error: error.message || 'Errore Tuya' });
  }
};
