// Caller owns the transaction. Lock the owner before locking a source/bean/brew.
// A rollback restores the counter; deleting a committed brew never reuses its number.
async function allocateBrewNumber(conn, ownerId) {
  let rows;
  try {
    [rows] = await conn.query('SELECT next_brew_number FROM users WHERE id = ? FOR UPDATE', [ownerId]);
  } catch (error) {
    if (error.code === 'ER_BAD_FIELD_ERROR') {
      throw Object.assign(new Error('Brew numbering migration is required'), { code: 'BREW_NUMBER_MIGRATION_REQUIRED' });
    }
    throw error;
  }
  const number = Number(rows[0]?.next_brew_number);
  if (!Number.isInteger(number) || number < 1 || number >= 2147483647) {
    throw Object.assign(new Error('Brew number cannot be allocated'), { code: 'BREW_NUMBER_UNAVAILABLE' });
  }
  await conn.query('UPDATE users SET next_brew_number = next_brew_number + 1 WHERE id = ?', [ownerId]);
  return number;
}
module.exports = { allocateBrewNumber };
