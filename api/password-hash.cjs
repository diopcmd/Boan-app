const { randomBytes, scryptSync, timingSafeEqual } = require('node:crypto');

const KEY_LENGTH = 64;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const HASH_PATTERN = /^scrypt\$v1\$([0-9a-f]{32})\$([0-9a-f]{128})$/;

function hashPassword(password) {
  const salt = randomBytes(16);
  const derivedKey = scryptSync(String(password), salt, KEY_LENGTH, SCRYPT_OPTIONS);
  return `scrypt$v1$${salt.toString('hex')}$${derivedKey.toString('hex')}`;
}

function verifyPassword(password, storedValue, legacyBase64) {
  const stored = String(storedValue || '');
  const match = stored.match(HASH_PATTERN);
  if (match) {
    const salt = Buffer.from(match[1], 'hex');
    const expected = Buffer.from(match[2], 'hex');
    const actual = scryptSync(String(password), salt, KEY_LENGTH, SCRYPT_OPTIONS);
    return timingSafeEqual(actual, expected);
  }
  if (stored.startsWith('scrypt$')) return false;

  const expectedValue = legacyBase64 ? Buffer.from(stored, 'base64').toString('utf8') : stored;
  const actual = Buffer.from(String(password));
  const expected = Buffer.from(expectedValue);
  const maxLength = Math.max(actual.length, expected.length);
  const paddedActual = Buffer.concat([actual, Buffer.alloc(maxLength - actual.length)]);
  const paddedExpected = Buffer.concat([expected, Buffer.alloc(maxLength - expected.length)]);
  return timingSafeEqual(paddedActual, paddedExpected) && actual.length === expected.length;
}

module.exports = { hashPassword, verifyPassword };