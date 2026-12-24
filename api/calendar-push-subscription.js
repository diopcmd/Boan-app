import pushModule from './calendar-push.cjs';
import { isAllowedOrigin } from './_security.js';

const handler = pushModule.createSubscriptionHandler();

export default function(req, res) {
  const origin = req.headers.origin || '';
  if (!isAllowedOrigin(origin)) return res.status(403).json({ok:false, error:'Origine non autorisée.'});
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Session-Token');
  if (req.method === 'OPTIONS') return res.status(200).end();
  return handler(req, res);
}
