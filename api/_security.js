import { timingSafeEqual } from 'node:crypto';

const PRODUCTION_ORIGIN = 'https://boan-app-9u5e.vercel.app';
const LOCAL_ORIGINS = ['http://localhost:3000', 'http://localhost:5000'];

export function isAllowedOrigin(origin) {
  if (!origin) return true;
  const normalized = String(origin).trim();
  const configured = String(process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map(function(value) { return value.trim(); })
    .filter(Boolean);
  return normalized === PRODUCTION_ORIGIN
    || LOCAL_ORIGINS.indexOf(normalized) >= 0
    || configured.indexOf(normalized) >= 0;
}

export function isAuthorizedCronCall(req) {
  const secret = String(process.env.CRON_SECRET || '');
  if (secret.length < 32) return false;
  const authHeader = String(req.headers.authorization || '');
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const customHeader = String(req.headers['x-cron-secret'] || '').trim();
  return secureEquals(bearer, secret) || secureEquals(customHeader, secret);
}

export function isAllowedImmediateNotification(role, eventType) {
  return eventType === 'vente_bete' && ['fondateur', 'fallou'].indexOf(role) >= 0;
}

function secureEquals(a, b) {
  if (!a || !b) return false;
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  try {
    return timingSafeEqual(left, right);
  } catch {
    return false;
  }
}
