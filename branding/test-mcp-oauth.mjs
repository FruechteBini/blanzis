import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const base = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const externalBase = process.env.TEST_EXTERNAL_URL;
const issuer = process.env.TEST_ISSUER || 'https://test.invalid';
const clientId = 'https://chatgpt.com/oauth/client.json';
const redirect = 'https://chatgpt.com/connector_platform_oauth_redirect';
const form = value => new URLSearchParams(value);
const verifier = crypto.randomBytes(32).toString('base64url');
const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
const password = crypto.randomBytes(18).toString('base64url');
async function expectStatus(response, expected) {
  if (response.status !== expected) throw new Error(`Expected ${expected}, got ${response.status}: ${await response.text()}`);
}

let response = await fetch(`${base}/api/v1/auth/setup`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'oauth_test', display_name: 'OAuth Test', password }),
});
await expectStatus(response, 201);
response = await fetch(`${base}/api/v1/auth/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'oauth_test', password }),
});
await expectStatus(response, 200);
const cookie = response.headers.getSetCookie().map(item => item.split(';')[0]).join('; ');
assert.ok(cookie);

const authUrl = new URL(`${base}/oauth/authorize`);
for (const [key, value] of Object.entries({ response_type: 'code', client_id: clientId,
  redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256',
  resource: `${issuer}/mcp`, scope: 'mcp offline_access', state: 'test-state' })) authUrl.searchParams.set(key, value);
response = await fetch(authUrl, { headers: { cookie } });
const page = await response.text();
assert.equal(response.status, 200, page.slice(0, 250));
const nonce = page.match(/name="nonce" value="([^"]+)"/)?.[1];
assert.ok(nonce);

response = await fetch(`${base}/oauth/authorize`, { method: 'POST', redirect: 'manual',
  headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
  body: form({ nonce, decision: 'allow' }) });
assert.equal(response.status, 302);
const callback = new URL(response.headers.get('location'));
assert.equal(callback.origin, 'https://chatgpt.com');
assert.equal(callback.searchParams.get('iss'), issuer);
assert.equal(callback.searchParams.get('state'), 'test-state');
const code = callback.searchParams.get('code');
assert.ok(code);

response = await fetch(`${base}/oauth/token`, { method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: form({ grant_type: 'authorization_code', client_id: clientId,
    redirect_uri: redirect, code, code_verifier: crypto.randomBytes(32).toString('base64url'),
    resource: `${issuer}/mcp` }) });
assert.equal(response.status, 400);

response = await fetch(`${base}/oauth/token`, { method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: form({ grant_type: 'authorization_code', client_id: clientId,
    redirect_uri: redirect, code, code_verifier: verifier, resource: `${issuer}/mcp` }) });
await expectStatus(response, 200);
let tokens = await response.json();
assert.ok(tokens.access_token?.startsWith('bmcp_'));
assert.ok(tokens.refresh_token?.startsWith('bmcr_'));
response = await fetch(`${base}/oauth/token`, { method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: form({ grant_type: 'authorization_code', client_id: clientId,
    redirect_uri: redirect, code, code_verifier: verifier, resource: `${issuer}/mcp` }) });
assert.equal(response.status, 400); // Authorization code is single use.

async function mcpStatus(token) {
  const result = await fetch(`${base}/mcp`, { method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({jsonrpc:'2.0', id:1, method:'tools/list'}) });
  return { status: result.status, body: await result.json() };
}
let mcp = await mcpStatus(tokens.access_token);
assert.equal(mcp.status, 200, JSON.stringify(mcp.body));
assert.ok(Array.isArray(mcp.body.result?.tools));

response = await fetch(`${base}/api/v1/tasks`, { headers: { authorization: `Bearer ${tokens.access_token}` } });
await expectStatus(response, 200); // Loopback only, for MCP's internal API bridge.
if (externalBase) {
  response = await fetch(`${externalBase}/api/v1/tasks`, {
    headers: { authorization: `Bearer ${tokens.access_token}` },
  });
  assert.equal(response.status, 401); // No OAuth credential on the external REST API.
}

response = await fetch(`${base}/oauth/token`, { method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: form({ grant_type: 'refresh_token', client_id: clientId,
    refresh_token: tokens.refresh_token, resource: `${issuer}/mcp` }) });
await expectStatus(response, 200);
const refreshed = await response.json();
response = await fetch(`${base}/oauth/token`, { method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: form({ grant_type: 'refresh_token', client_id: clientId,
    refresh_token: tokens.refresh_token, resource: `${issuer}/mcp` }) });
assert.equal(response.status, 400); // Old refresh token is single use.
assert.equal((await mcpStatus(tokens.access_token)).status, 401);
assert.equal((await mcpStatus(refreshed.access_token)).status, 200);

response = await fetch(`${base}/oauth/revoke`, { method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: form({ client_id: clientId, token: refreshed.refresh_token }) });
assert.equal(response.status, 200);
assert.equal((await mcpStatus(refreshed.access_token)).status, 401);
console.log('MCP OAuth authorization, PKCE, refresh, revocation and MCP access passed.');
