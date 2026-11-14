// api/ai.js — Vercel Serverless Function
// Proxy Anthropic API : clé cachée côté serveur

import { createHmac, timingSafeEqual } from 'node:crypto';
import { isAllowedOrigin } from './_security.js';

export default async function handler(req, res) {
  const reqOrigin = req.headers.origin || '';
  const originOk = isAllowedOrigin(reqOrigin);
  if (!originOk) {
    return res.status(403).json({ error: 'Origin non autorise' });
  }

  if (reqOrigin) {
    res.setHeader('Access-Control-Allow-Origin', reqOrigin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Session-Token');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const sessionToken = req.headers['x-session-token'];
  const sessionPayload = verifySession(sessionToken);
  if (!sessionPayload) {
    return res.status(401).json({ error: 'Session invalide' });
  }
  if (sessionPayload.role !== 'fondateur') {
    return res.status(403).json({ error: 'Assistant IA réservé au Fondateur' });
  }

  const { system, messages } = req.body || {};
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > 12) {
    return res.status(400).json({ error: 'Format de messages invalide' });
  }
  if (system !== undefined && (typeof system !== 'string' || system.length > 20000)) {
    return res.status(413).json({ error: 'Contexte IA trop volumineux' });
  }
  var totalMessageChars=0;
  for (var i=0;i<messages.length;i++) {
    var message=messages[i];
    if (!message||['user','assistant'].indexOf(message.role)<0||typeof message.content!=='string') {
      return res.status(400).json({ error: 'Format de message invalide' });
    }
    totalMessageChars+=message.content.length;
  }
  if (totalMessageChars>20000) return res.status(413).json({ error: 'Messages IA trop volumineux' });
  if (!process.env.ANTHROPIC_API_KEY) return res.status(503).json({ error: 'Service IA non configuré' });

  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-20250514',
        max_tokens: 1024,
        system, messages,
      }),
    });
    const data = await response.json();
    return res.status(200).json(data);
  } catch (e) {
    return res.status(500).json({ error: 'Erreur interne du service IA' });
  }
}

function verifySession(token) {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) return false;
  if (!token) return false;
  try {
    const [payloadB64, hmac] = token.split('.');
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64').toString());
    if (payload.exp < Date.now()) return false;
    const expected = createHmac('sha256', secret)
      .update(JSON.stringify(payload)).digest('hex');
    try {
      if (!timingSafeEqual(Buffer.from(hmac), Buffer.from(expected))) return null;
    } catch {
      if (hmac !== expected) return null;
    }
    return payload;
  } catch { return false; }
}
