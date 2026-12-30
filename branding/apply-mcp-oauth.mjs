import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
function patch(path, pairs) {
  let source = readFileSync(path, 'utf8');
  for (const [before, after] of pairs) {
    if (source.split(before).length !== 2) throw new Error(`OAuth patch anchor changed: ${path}`);
    source = source.replace(before, after);
  }
  writeFileSync(path, source);
}

copyFileSync(join(here, 'features/mcp-oauth.js'), 'server/mcp/oauth.js');

patch('server/index.js', [
  ["import mcpRouter from './mcp/server.js';", "import mcpRouter from './mcp/server.js';\nimport mcpOAuthRouter, { ensureMcpOAuthTables } from './mcp/oauth.js';"],
  ["app.use('/mcp', apiLimiter, requireAuth, trackAdmittedWrite, mcpRouter);", "app.use(mcpOAuthRouter);\napp.use('/mcp', apiLimiter, requireAuth, trackAdmittedWrite, mcpRouter);"],
  ["const server = app.listen(PORT, BIND_ADDRESS, () => {", "ensureMcpOAuthTables();\nconst server = app.listen(PORT, BIND_ADDRESS, () => {"],
]);

patch('server/auth.js', [
  ["import crypto from 'node:crypto';", "import crypto from 'node:crypto';\nimport { isMcpOAuthToken, isMcpOrLoopback, challengeMcp } from './mcp/oauth.js';"],
  ["  if (!row) return null;\n\n  // Buchfuehrung, kein Teil der Anfrage:",
   "  if (!row || (row.kind === 'oauth_mcp' && !isMcpOrLoopback(req))) return null;\n\n  // Buchfuehrung, kein Teil der Anfrage:"],
  ["  const apiToken = authenticateApiToken(req);\n  if (apiToken) {",
   "  const apiToken = authenticateApiToken(req);\n  // A presented OAuth credential must never fall back to a browser session.\n  if (!apiToken && isMcpOAuthToken(extractApiToken(req))) {\n    return req.originalUrl?.startsWith('/mcp')\n      ? challengeMcp(res)\n      : res.status(401).json({ error: 'Not authenticated.', code: 401 });\n  }\n  if (apiToken) {"],
  ["  res.status(401).json({ error: 'Not authenticated.', code: 401 });\n}\n\n/**\n * Prüft ob der authentifizierte User Admin-Rolle hat.",
   "  if (req.originalUrl?.startsWith('/mcp')) return challengeMcp(res);\n  res.status(401).json({ error: 'Not authenticated.', code: 401 });\n}\n\n/**\n * Prüft ob der authentifizierte User Admin-Rolle hat."],
]);
