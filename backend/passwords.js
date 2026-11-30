const { randomBytes, scrypt, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const derive = promisify(scrypt);
const options = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function validPassword(password) {
  return typeof password === 'string' && password.length >= 12 && password.length <= 128;
}
async function hashPassword(password) {
  if (!validPassword(password)) throw new Error('密碼需為 12～128 字元');
  const salt = randomBytes(16).toString('hex');
  const hash = await derive(password, salt, 64, options);
  return `scrypt$${salt}$${hash.toString('hex')}`;
}
async function verifyPassword(password, stored = '') {
  const parts = /^scrypt\$([a-f0-9]{32})\$([a-f0-9]{128})$/.exec(stored);
  const hash = await derive(typeof password === 'string' ? password : '', parts?.[1] || '0'.repeat(32), 64, options);
  return timingSafeEqual(hash, parts ? Buffer.from(parts[2], 'hex') : Buffer.alloc(64)) && Boolean(parts);
}
const validUsername = username => typeof username === 'string' && /^[a-z0-9][a-z0-9_.-]{2,63}$/.test(username);
module.exports = { validPassword, hashPassword, verifyPassword, validUsername };
