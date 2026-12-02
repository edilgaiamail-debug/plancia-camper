module.exports = async function (req, res) {
  try {
    const url = 'https://vrmapi.victronenergy.com/v2/installations/1051087/diagnostics?count=100';
    const response = await fetch(url, {
      headers: { 'X-Authorization': 'Token ' + process.env.VRM_TOKEN }
    });
    const data = await response.json();
    res.status(response.status).json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
