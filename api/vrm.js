module.exports = async function (req, res) {
  try {
    const response = await fetch('https://victronenergy.com', {
      headers: { 'X-Authorization': 'Token ' + process.env.VRM_TOKEN }
    });
    const data = await response.json();
    res.status(response.status).json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
