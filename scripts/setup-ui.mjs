#!/usr/bin/env node
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { readConfiguration, saveConfiguration, validateConfiguration, configKeys } from './configuration.mjs';
import { root } from './lib.mjs';

const labels = {
  CLOUDFLARE_ACCOUNT_ID: ['Cloudflare account ID', '32-character account ID'],
  CLOUDFLARE_API_TOKEN: ['Cloudflare API token', 'Token stays on this computer'],
  ADMIN_EMAILS: ['Admin email(s)', 'you@your-domain.com'],
  TURNSTILE_HOSTNAMES: ['Frontend hostnames', 'app.your-domain.com,another-product.com'],
  WORKER_NAME: ['Worker name', 'central-waitlist'], ACCESS_TEAM_NAME: ['Zero Trust team name', 'your-team'],
  ACCESS_TEAM_DOMAIN: ['Access team domain', 'https://your-team.cloudflareaccess.com'],
  ACCESS_AUD: ['Access application audience', 'Application AUD tag'], ACCESS_MANUAL: ['Manual Access', '1 or 0'],
  CUSTOM_DOMAIN: ['Custom hostname', 'waitlist.your-domain.com'], CUSTOM_DOMAIN_ZONE_ID: ['Custom domain zone ID', '32-character zone ID']
};
const style = `*{box-sizing:border-box}body{margin:0;background:#f5f7f0;color:#1d2c22;font:15px/1.5 system-ui,sans-serif}main{max-width:560px;margin:7vh auto;padding:32px;background:white;border:1px solid #dfe6d8;border-radius:16px}h1{font-size:30px;letter-spacing:-1px;margin:8px 0}p,small{color:#65705e}label{display:block;font-weight:600;margin:18px 0 6px}input{display:block;width:100%;font:inherit;padding:11px;border:1px solid #cdd8c5;border-radius:7px}button{width:100%;margin-top:24px;padding:13px;background:#213626;color:white;border:0;border-radius:7px;font:inherit;cursor:pointer}button:disabled{opacity:.5}a{color:#386521}.badge{background:#d7f47b;display:inline-block;padding:4px 9px;border-radius:6px;font-size:12px}#status{white-space:pre-wrap}#status.error{color:#a13c29}@media(max-width:600px){main{margin:20px 12px;padding:24px}}`;
const script = `const form=document.querySelector('form'),status=document.getElementById('status'),button=document.querySelector('button');form.addEventListener('submit',async event=>{event.preventDefault();button.disabled=true;status.textContent='Saving locally…';status.className='';try{const response=await fetch(location.pathname+'/save',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(form)))});const result=await response.json();if(!response.ok)throw new Error(result.error||'Configuration could not be saved.');form.querySelectorAll('input').forEach(input=>{input.value='';});form.hidden=true;status.textContent='Saved privately. Return to your agent; it can now finish deployment.';}catch(error){status.textContent=error.message;status.className='error';button.disabled=false;}});`;

function page(path, { missing, invalid }) {
  const keys = [...new Set([...missing, ...invalid.map(i => i.key)])];
  const fields = keys.map(key => {
    const [label, placeholder] = labels[key] || [key, ''];
    return `<label for="${key}">${label}</label><input id="${key}" name="${key}" type="${key === 'CLOUDFLARE_API_TOKEN' ? 'password' : 'text'}" placeholder="${placeholder}" autocomplete="off" spellcheck="false" required maxlength="4096">`;
  }).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Set up Waitroom</title><link rel="stylesheet" href="${path}/style.css"><script src="${path}/app.js" defer></script></head><body><main><span class="badge">Local setup · 127.0.0.1</span><h1>Connect Cloudflare</h1><p>Your agent handles installation and deployment. Enter only the missing details below. Credentials are saved to this checkout's private .env file and are never returned to the agent.</p><p><a href="https://dash.cloudflare.com/" target="_blank" rel="noopener noreferrer">Cloudflare dashboard ↗</a> · <a href="https://dash.cloudflare.com/profile/api-tokens" target="_blank" rel="noopener noreferrer">Create API token ↗</a></p><form>${fields}<button type="submit">${keys.length ? 'Save and return to agent' : 'Configuration ready — continue'}</button></form><p id="status" role="status" aria-live="polite"></p><small>This form closes after saving or after 10 minutes. No terminal commands are needed.</small></main></body></html>`;
}

export async function startSetupForm({ directory = root, env = process.env, onSaved = () => {}, timeoutMs = 600000 } = {}) {
  const path = '/setup/' + randomBytes(24).toString('hex');
  let origin;
  let saved = false;
  const server = createServer(async (request, response) => {
    const send = (status, body, type = 'application/json; charset=utf-8') => {
      response.writeHead(status, {
        'Content-Type': type, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Connection': 'close',
        'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
      });
      response.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
    };
    if (request.headers.host !== new URL(origin).host || request.headers['sec-fetch-site'] === 'cross-site') return send(403, { error: 'Local setup only.' });
    if (!request.url || ![path, path + '/app.js', path + '/style.css', path + '/save'].includes(request.url)) return send(404, { error: 'Not found.' });
    try {
      if (request.method === 'GET' && request.url === path + '/style.css') return send(200, style, 'text/css; charset=utf-8');
      if (request.method === 'GET' && request.url === path + '/app.js') return send(200, script, 'text/javascript; charset=utf-8');
      if (request.method === 'GET' && request.url === path) {
        const config = await readConfiguration({ directory, env });
        return send(200, page(path, validateConfiguration(config)), 'text/html; charset=utf-8');
      }
      if (request.method !== 'POST' || request.url !== path + '/save') return send(405, { error: 'Method not allowed.' });
      if (request.headers.origin !== origin) return send(403, { error: 'Invalid request origin.' });
      if (request.headers['content-type']?.split(';')[0].trim() !== 'application/json') return send(415, { error: 'Use JSON.' });
      if (saved) return send(409, { error: 'Configuration was already saved.' });
      let length = 0, chunks = [];
      for await (const chunk of request) { length += chunk.length; if (length <= 16384) chunks.push(chunk); }
      if (length > 16384) return send(413, { error: 'Setup payload is too large.' });
      let supplied;
      try { supplied = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(400, { error: 'Invalid JSON.' }); }
      if (!supplied || Array.isArray(supplied) || typeof supplied !== 'object' || Object.entries(supplied).some(([key, value]) => !configKeys.includes(key) || typeof value !== 'string')) return send(400, { error: 'Invalid setup fields.' });
      const config = { ...await readConfiguration({ directory, env }), ...supplied };
      const { missing, invalid } = validateConfiguration(config);
      if (missing.length || invalid.length) return send(400, { error: [...missing.map(key => key + ' is required.'), ...invalid.map(i => i.key + ': ' + i.message)].join('\n') });
      await saveConfiguration(config, { directory });
      saved = true;
      response.once('finish', () => { onSaved(); close(); });
      return send(200, { saved: true });
    } catch { return send(400, { error: 'Configuration was not saved. Ensure .env is a regular, gitignored file and retry.' }); }
  });
  await new Promise((resolveListening, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolveListening); });
  origin = `http://127.0.0.1:${server.address().port}`;
  const timer = setTimeout(() => close(), timeoutMs);
  timer.unref();
  function close() { clearTimeout(timer); server.close(); server.closeIdleConnections(); }
  return { url: origin + path, close };
}

function openBrowser(url) {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'rundll32' : 'xdg-open';
  const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url];
  const child = spawn(command, args, { stdio: 'ignore', detached: true });
  child.on('error', () => {});
  child.unref();
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  startSetupForm({ onSaved: () => console.log(JSON.stringify({ configuration_saved: true })) })
    .then(form => { console.log(JSON.stringify({ setup_url: form.url })); if (process.argv.includes('--open')) openBrowser(form.url); })
    .catch(() => { console.error('Could not start the local setup form.'); process.exitCode = 1; });
}
