/** A deliberately narrow OAuth 2.1 issuer for the Blanzis MCP connection. */
import express from 'express';
import crypto from 'node:crypto';
import rateLimit from 'express-rate-limit';
import * as db from '../db.js';
import { isActiveAccount } from '../services/household-members.js';

const origin = process.env.BASE_URL?.replace(/\/$/, '');
const resource = `${origin}/mcp`;
const clientId = 'https://chatgpt.com/oauth/client.json';
const redirectUri = 'https://chatgpt.com/connector_platform_oauth_redirect';
const allowedScopes = new Set(['mcp', 'offline_access']);
const accessSeconds = 3600;
const refreshSeconds = 30 * 24 * 3600;
const router = express.Router();
router.use('/oauth', rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false }));

function hash(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function random(prefix) { return prefix + crypto.randomBytes(32).toString('base64url'); }
function iso(seconds) { return new Date(Date.now() + seconds * 1000).toISOString(); }
function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function formPage(title, body) {
  return `<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)} – Blanzis</title><style>body{font:16px system-ui;max-width:38rem;margin:4rem auto;padding:0 1rem;line-height:1.5}button{padding:.75rem 1rem;font:inherit}a{color:#154b9d}</style><h1>${escapeHtml(title)}</h1>${body}</html>`;
}
function noStore(res) { res.set('Cache-Control', 'no-store'); }
function validClient(params) {
  return params.client_id === clientId && params.redirect_uri === redirectUri;
}
function requestedScopes(value) {
  const scopes = String(value || 'mcp').split(/\s+/).filter(Boolean);
  return scopes.length > 0 && scopes.every(scope => allowedScopes.has(scope)) ? [...new Set(scopes)] : null;
}

export function ensureMcpOAuthTables() {
  if (!origin || !origin.startsWith('https://')) throw new Error('MCP OAuth requires an HTTPS BASE_URL');
  db.get().exec(`
    CREATE TABLE IF NOT EXISTS blanzis_mcp_oauth_codes (
      code_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      client_id TEXT NOT NULL,
      redirect_uri TEXT NOT NULL,
      code_challenge TEXT NOT NULL,
      resource TEXT NOT NULL,
      scope TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS blanzis_mcp_oauth_grants (
      refresh_hash TEXT PRIMARY KEY,
      api_token_id INTEGER NOT NULL UNIQUE REFERENCES api_tokens(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      client_id TEXT NOT NULL,
      resource TEXT NOT NULL,
      scope TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
  `);
}

export function isMcpOAuthToken(token) { return token.startsWith('bmcp_'); }
export function isMcpOrLoopback(req) {
  if (req.originalUrl?.split('?')[0].match(/^\/mcp\/?$/)) return true;
  const address = req.socket?.remoteAddress;
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}
export function challengeMcp(res) {
  res.set('WWW-Authenticate', `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`);
  return res.status(401).json({error: 'OAuth authorization required.', code: 401});
}

// Fetch only the fixed ChatGPT metadata URL. Never follow a caller-supplied URL.
let clientCheckedUntil = 0;
async function checkClientMetadata() {
  if (Date.now() < clientCheckedUntil) return true;
  const response = await fetch(clientId, { redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (!response.ok) return false;
  const info = await response.json();
  const valid = info.client_id === clientId && info.redirect_uris?.includes(redirectUri)
    && info.response_types?.includes('code')
    && info.token_endpoint_auth_methods_supported?.includes('none');
  if (valid) clientCheckedUntil = Date.now() + 3600_000;
  return valid;
}

router.get('/.well-known/oauth-protected-resource', (_req, res) => {
  noStore(res);
  res.json({ resource, authorization_servers: [origin], scopes_supported: [...allowedScopes] });
});
router.get('/.well-known/oauth-protected-resource/mcp', (_req, res) => {
  noStore(res);
  res.json({ resource, authorization_servers: [origin], scopes_supported: [...allowedScopes] });
});
router.get('/.well-known/oauth-authorization-server', (_req, res) => {
  noStore(res);
  res.json({
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    revocation_endpoint: `${origin}/oauth/revoke`,
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    token_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    response_types_supported: ['code'],
    scopes_supported: [...allowedScopes],
  });
});

function authorizeParams(input) {
  const scopes = requestedScopes(input.scope);
  if (input.response_type !== 'code' || !validClient(input)
      || input.code_challenge_method !== 'S256'
      || !/^[A-Za-z0-9_-]{43,128}$/.test(String(input.code_challenge || ''))
      || input.resource !== resource || !scopes
      || typeof input.state !== 'string' || input.state.length > 1024) return null;
  return { client_id: clientId, redirect_uri: redirectUri,
    code_challenge: input.code_challenge, resource, scope: scopes.join(' '), state: input.state };
}

router.get('/oauth/authorize', async (req, res) => {
  noStore(res);
  const params = authorizeParams(req.query);
  if (!params) return res.status(400).send(formPage('Ungültige Anfrage', '<p>Die OAuth-Anfrage konnte nicht geprüft werden.</p>'));
  try {
    if (!await checkClientMetadata()) throw new Error('Client metadata validation failed');
    const userId = req.session?.userId;
    if (!userId || !isActiveAccount(userId, { db: db.get() })) {
      return res.status(401).send(formPage('Bei Blanzis anmelden', '<p>Öffne <a href="/" target="_blank" rel="noopener">Blanzis</a>, melde dich an und lade diese Seite danach erneut.</p>'));
    }
    const nonce = random('consent_');
    req.session.blanzisMcpConsent = { nonce, params, expires_at: Date.now() + 300_000 };
    return res.send(formPage('ChatGPT mit Blanzis verbinden', `<p>ChatGPT erhält über MCP Zugriff auf Blanzis mit den Rechten deines angemeldeten Kontos. Es kann Daten lesen und Änderungen ausführen.</p><form method="post" action="/oauth/authorize"><input type="hidden" name="nonce" value="${escapeHtml(nonce)}"><button type="submit" name="decision" value="allow">Zugriff erlauben</button> <button type="submit" name="decision" value="deny">Ablehnen</button></form>`));
  } catch {
    return res.status(503).send(formPage('Verbindung derzeit nicht möglich', '<p>Die Anmeldung konnte nicht geprüft werden. Versuche es später erneut.</p>'));
  }
});

router.post('/oauth/authorize', (req, res) => {
  noStore(res);
  const consent = req.session?.blanzisMcpConsent;
  delete req.session?.blanzisMcpConsent;
  if (!consent || consent.expires_at < Date.now() || !safeEqual(req.body?.nonce, consent.nonce)
      || !req.session?.userId || !isActiveAccount(req.session.userId, { db: db.get() })) {
    return res.status(400).send(formPage('Anfrage abgelaufen', '<p>Starte die Verbindung erneut in ChatGPT.</p>'));
  }
  const params = consent.params;
  const target = new URL(params.redirect_uri);
  if (params.state) target.searchParams.set('state', params.state);
  target.searchParams.set('iss', origin);
  if (req.body?.decision !== 'allow') {
    target.searchParams.set('error', 'access_denied');
    return res.redirect(302, target.toString());
  }
  const code = random('bmcc_');
  db.get().prepare(`INSERT INTO blanzis_mcp_oauth_codes
    (code_hash,user_id,client_id,redirect_uri,code_challenge,resource,scope,expires_at)
    VALUES (?,?,?,?,?,?,?,?)`).run(hash(code), req.session.userId, params.client_id,
      params.redirect_uri, params.code_challenge, resource, params.scope, Date.now() + 300_000);
  target.searchParams.set('code', code);
  return res.redirect(302, target.toString());
});

function tokenError(res, error) {
  noStore(res);
  return res.status(400).json({ error });
}
function issueTokens(database, userId, scope, priorId = null) {
  const accessToken = random('bmcp_');
  const refreshToken = random('bmcr_');
  const expiry = iso(accessSeconds);
  const refreshExpiry = Date.now() + refreshSeconds * 1000;
  database.transaction(() => {
    if (priorId) {
      database.prepare('UPDATE api_tokens SET token_hash=?, token_prefix=?, expires_at=?, revoked_at=NULL, last_used_at=NULL WHERE id=?')
        .run(hash(accessToken), accessToken.slice(0, 12), expiry, priorId);
      database.prepare('UPDATE blanzis_mcp_oauth_grants SET refresh_hash=?, expires_at=? WHERE api_token_id=?')
        .run(hash(refreshToken), refreshExpiry, priorId);
    } else {
      const result = database.prepare(`INSERT INTO api_tokens
        (name,token_hash,token_prefix,created_by,subject_user_id,kind,expires_at,scopes)
        VALUES (?,?,?,?,?,'oauth_mcp',?,NULL)`)
        .run('ChatGPT MCP', hash(accessToken), accessToken.slice(0, 12), userId, userId, expiry);
      database.prepare(`INSERT INTO blanzis_mcp_oauth_grants
        (refresh_hash,api_token_id,user_id,client_id,resource,scope,expires_at)
        VALUES (?,?,?,?,?,?,?)`).run(hash(refreshToken), result.lastInsertRowid,
          userId, clientId, resource, scope, refreshExpiry);
    }
  })();
  return { access_token: accessToken, token_type: 'Bearer', expires_in: accessSeconds,
    refresh_token: refreshToken, scope };
}

router.post('/oauth/token', (req, res) => {
  noStore(res);
  const body = req.body || {};
  if (body.client_id !== clientId || (body.resource && body.resource !== resource))
    return tokenError(res, 'invalid_client');
  if (body.grant_type === 'authorization_code') {
    if (body.redirect_uri !== redirectUri || !/^[A-Za-z0-9_-]{43,128}$/.test(String(body.code_verifier || '')))
      return tokenError(res, 'invalid_grant');
    const database = db.get();
    const row = database.prepare('SELECT * FROM blanzis_mcp_oauth_codes WHERE code_hash=?').get(hash(String(body.code || '')));
    if (!row || row.expires_at < Date.now() || row.client_id !== clientId
        || row.redirect_uri !== body.redirect_uri || row.resource !== resource
        || !isActiveAccount(row.user_id, { db: database })
        || !safeEqual(crypto.createHash('sha256').update(body.code_verifier).digest('base64url'), row.code_challenge))
      return tokenError(res, 'invalid_grant');
    database.prepare('DELETE FROM blanzis_mcp_oauth_codes WHERE code_hash=?').run(hash(body.code));
    return res.json(issueTokens(database, row.user_id, row.scope));
  }
  if (body.grant_type === 'refresh_token') {
    const database = db.get();
    const row = database.prepare(`SELECT g.*, t.revoked_at FROM blanzis_mcp_oauth_grants g
      JOIN api_tokens t ON t.id=g.api_token_id WHERE g.refresh_hash=?`)
      .get(hash(String(body.refresh_token || '')));
    if (!row || row.expires_at < Date.now() || row.revoked_at || row.client_id !== clientId
        || row.resource !== resource || !isActiveAccount(row.user_id, { db: database }))
      return tokenError(res, 'invalid_grant');
    return res.json(issueTokens(database, row.user_id, row.scope, row.api_token_id));
  }
  return tokenError(res, 'unsupported_grant_type');
});

router.post('/oauth/revoke', (req, res) => {
  noStore(res);
  if (req.body?.client_id !== clientId) return tokenError(res, 'invalid_client');
  const database = db.get();
  const token = String(req.body?.token || '');
  const row = token.startsWith('bmcr_')
    ? database.prepare('SELECT api_token_id FROM blanzis_mcp_oauth_grants WHERE refresh_hash=?').get(hash(token))
    : token.startsWith('bmcp_')
      ? database.prepare("SELECT id AS api_token_id FROM api_tokens WHERE kind='oauth_mcp' AND token_hash=?").get(hash(token))
      : null;
  if (row) database.prepare("UPDATE api_tokens SET revoked_at=strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id=?")
    .run(row.api_token_id);
  return res.status(200).end();
});

export default router;
