import { lstat, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export function validateConnector(record) {
  const url = new URL(record.api_base);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('Connector URL must be an HTTPS origin.');
  if (!/^wrm_[A-Za-z0-9_-]{43}$/.test(record.token || '')) throw new Error('Invalid connector credential file.');
  return new URL('/mcp', url);
}

export async function forwardMessage(message, record, fetcher = fetch) {
  const endpoint = validateConnector(record);
  const params = message.params || {};
  const version = params._meta?.['io.modelcontextprotocol/protocolVersion'] || (message.method === 'initialize' ? params.protocolVersion : '2025-11-25');
  const headers = { Authorization: `Bearer ${record.token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': version };
  if (version === '2026-07-28') {
    headers['Mcp-Method'] = message.method;
    if (params.name !== undefined || params.uri !== undefined) {
      const name = String(params.name ?? params.uri);
      headers['Mcp-Name'] = /^[\x21-\x7e]+$/.test(name) && !name.startsWith('=?base64?') ? name : '=?base64?' + Buffer.from(name).toString('base64') + '?=';
    }
  }
  const response = await fetcher(endpoint, { method: 'POST', headers, body: JSON.stringify(message), redirect: 'error', signal: AbortSignal.timeout(20000) });
  const notification = !Object.hasOwn(message, 'id');
  if (response.status === 202 && notification) return null;
  if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('Connector returned an unexpected response.');
  const data = await response.json();
  if (data.jsonrpc === '2.0') return notification ? null : data;
  throw new Error(response.status === 401 ? 'Connector token expired or revoked.' : response.status === 429 ? 'Connector rate limit reached.' : 'Connector request failed.');
}

async function main() {
  const path = process.argv[2];
  if (!path || process.argv.length !== 3) throw new Error('Pass the private connector credential file path.');
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || process.platform !== 'win32' && (info.mode & 0o077)) throw new Error('Use a regular connector credential file with mode 600.');
  const record = JSON.parse(await readFile(path, 'utf8')); validateConnector(record);
  let buffer = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
      if (!line.trim()) continue;
      if (Buffer.byteLength(line) > 16384) throw new Error('MCP input exceeds 16 KiB.');
      let message;
      try { message = JSON.parse(line); } catch { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON' } }) + '\n'); continue; }
      if (!message || typeof message !== 'object' || Array.isArray(message)) { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid JSON-RPC request' } }) + '\n'); continue; }
      try { const result = await forwardMessage(message, record); if (result) process.stdout.write(JSON.stringify(result) + '\n'); }
      catch { if (Object.hasOwn(message, 'id')) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: 'Waitroom connector unavailable. Check the token lifetime, scope, and server status.' } }) + '\n'); }
    }
    if (Buffer.byteLength(buffer) > 16384) throw new Error('MCP input exceeds 16 KiB.');
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(() => { console.error('Unable to start Waitroom MCP. Check the private credential path, permissions, and HTTPS URL.'); process.exitCode = 1; });
