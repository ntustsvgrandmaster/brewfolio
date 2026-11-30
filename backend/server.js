const path = require('node:path');
// Plain nodemon must load the same .env as npm start. Platform/shell variables take precedence.
try { process.loadEnvFile(path.join(__dirname, '../.env')); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
const { createApp } = require('./app');

const PORT = Number(process.env.PORT || 3001);
createApp().listen(PORT, '0.0.0.0', () => {
  console.log(`✅ Coffee API listening on 0.0.0.0:${PORT}`);
});
