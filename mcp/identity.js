// Capabilities live only in server memory. JSON tool arguments cannot forge an identity.
const owners = new WeakMap();
function verifiedOAuthIdentity(userId) {
  if (!Number.isSafeInteger(userId) || userId < 1 || userId > 2147483647) throw new Error('Invalid OAuth user');
  const identity = Object.freeze({});
  owners.set(identity, userId);
  return identity;
}
function ownerForIdentity(identity) {
  const owner = identity && owners.get(identity);
  if (!owner) throw new Error('Verified OAuth identity required for real MCP data');
  return owner;
}
module.exports = { verifiedOAuthIdentity, ownerForIdentity };
