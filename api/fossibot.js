module.exports = async function (req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed' });
  }
  const base = process.env.FOSSIBOT_BRIDGE_URL;
  const key = process.env.FOSSIBOT_BRIDGE_KEY;
  if (!base || !key) return res.status(503).json({ error: 'Fossibot bridge not configured' });
  try {
    const bridgeBase = base.endsWith('/') ? base.slice(0, -1) : base;
    const response = await fetch(bridgeBase + '/api/fossibot', {
      headers: { Authorization: 'Bearer ' + key },
      cache: 'no-store'
    });
    const data = await response.json();
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    return res.status(response.status).json(data);
  } catch (err) {
    return res.status(502).json({ error: 'Fossibot bridge unavailable' });
  }
};
