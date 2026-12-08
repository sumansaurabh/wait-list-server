#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { readConfiguration, saveConfiguration, validateConfiguration } from './configuration.mjs';
import { root, run } from './lib.mjs';

const help = `Waitroom setup (Node 22.12+)
  node scripts/setup.mjs                     Configure, install, and deploy
  node scripts/setup.mjs --check --json      Read-only diagnostics; never prints values
  node scripts/setup.mjs --configure         Save supplied environment values; ask for missing ones in a terminal
  node scripts/setup.mjs --deploy            Install pinned dependencies and deploy saved configuration

Cloudflare credentials stay in the ignored .env file (mode 600).
If an agent cannot collect a secret securely, enter it in your own terminal
with --configure. Account/token/permission help: cloud.md.`;

export async function inspectSetup({ directory = root, env = process.env, nodeVersion = process.versions.node, probe = spawnSync } = {}) {
  const [major, minor] = nodeVersion.split('.').map(Number);
  const nodeOK = major > 22 || (major === 22 && minor >= 12);
  const npm = probe('npm', ['--version'], { cwd: directory, encoding: 'utf8', env, timeout: 10000 });
  const config = await readConfiguration({ directory, env });
  const { missing, invalid } = validateConfiguration(config);
  return {
    ready: nodeOK && npm.status === 0 && !missing.length && !invalid.length,
    node: { version: nodeVersion, supported: nodeOK },
    npm: { available: npm.status === 0 },
    dependencies_installed: existsSync(resolve(directory, 'node_modules/wrangler/bin/wrangler.js')),
    existing_installation: existsSync(resolve(directory, '.deploy/resources.json')),
    configuration: { present: Object.keys(config).filter(k => Boolean(config[k])), missing, invalid }
  };
}

async function ask(label) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return (await rl.question(label)).trim(); } finally { rl.close(); }
}
export async function askSecret(label, { input = process.stdin, output = process.stdout } = {}) {
  const muted = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
  const rl = createInterface({ input, output: muted, terminal: true, historySize: 0 });
  const abort = new AbortController();
  rl.once('SIGINT', () => abort.abort());
  try {
    // Install the terminal/input handlers before showing the prompt, even for immediate paste.
    const answer = rl.question('', { signal: abort.signal });
    output.write(label);
    return (await answer).trim();
  } catch (error) {
    if (abort.signal.aborted) throw new Error('Setup cancelled.');
    throw error;
  } finally {
    rl.close(); muted.end(); output.write('\n');
  }
}

const prompts = {
  CLOUDFLARE_ACCOUNT_ID: 'Cloudflare account ID: ',
  CLOUDFLARE_API_TOKEN: 'Cloudflare API token (hidden): ',
  ADMIN_EMAILS: 'Admin email(s), comma-separated: ',
  TURNSTILE_HOSTNAMES: 'Frontend DNS names, comma-separated: ',
  WORKER_NAME: 'Worker name: ', ACCESS_TEAM_NAME: 'Zero Trust team slug: ',
  ACCESS_TEAM_DOMAIN: 'Access team domain (https://team.cloudflareaccess.com): ',
  ACCESS_AUD: 'Access application AUD: ', ACCESS_MANUAL: 'Manual Access (1 or 0): ',
  CUSTOM_DOMAIN: 'Custom DNS hostname: ', CUSTOM_DOMAIN_ZONE_ID: 'Custom domain zone ID: '
};

export async function setup(args = process.argv.slice(2), options = {}) {
  const directory = options.directory || root;
  const env = options.env || process.env;
  const log = options.log || console.log;
  const execute = options.execute || run;
  const interactive = options.interactive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const prompt = options.prompt || ((key) => key === 'CLOUDFLARE_API_TOKEN' ? askSecret(prompts[key]) : ask(prompts[key]));
  if (args.includes('--help') || args.includes('-h')) { log(help); return 0; }
  const modes = args.filter(a => ['--check', '--configure', '--deploy'].includes(a));
  if (args.some(a => !['--check', '--configure', '--deploy', '--json'].includes(a)) || modes.length > 1 || (args.includes('--json') && !args.includes('--check'))) throw new Error('Use one setup mode. Run node scripts/setup.mjs --help.');
  let report = await inspectSetup({ ...options, directory, env });
  if (args.includes('--check')) {
    log(args.includes('--json') ? JSON.stringify(report, null, 2) : formatReport(report));
    return report.ready ? 0 : 2;
  }
  if (!report.node.supported || !report.npm.available) throw new Error('Use Node 22.12+ with npm, then rerun setup.');
  const config = await readConfiguration({ directory, env });
  let { missing, invalid } = validateConfiguration(config);
  while ((missing.length || invalid.length) && interactive) {
    const keys = [...new Set([...missing, ...invalid.map(i => i.key)])];
    for (const key of keys) {
      if (invalid.some(i => i.key === key)) log(`${key}: ${invalid.find(i => i.key === key).message}`);
      config[key] = await prompt(key);
    }
    ({ missing, invalid } = validateConfiguration(config));
  }
  if (missing.length || invalid.length) {
    // No partial credentials or values go into the diagnostic output.
    report.configuration = { ...report.configuration, missing, invalid };
    log(formatReport(report));
    return 2;
  }
  const changed = await saveConfiguration(config, { directory });
  log(changed.length ? `Saved .env privately (${changed.length} fields; values hidden).` : 'Using saved configuration in .env.');
  if (args.includes('--configure')) return 0;
  const childEnv = { ...env, ...config };
  log('Installing dependencies from package-lock.json.');
  execute('npm', ['ci'], { cwd: directory, env: childEnv });
  log('Running checks, provisioning Cloudflare resources, and deploying.');
  execute(process.execPath, [resolve(directory, 'scripts/deploy.mjs')], { cwd: directory, env: childEnv });
  return 0;
}

function formatReport(report) {
  const { missing, invalid } = report.configuration;
  return [
    `Node 22.12+: ${report.node.supported ? 'ready' : 'required'}. npm: ${report.npm.available ? 'ready' : 'required'}.`,
    missing.length ? `Missing: ${missing.join(', ')}.` : 'Required fields are present.',
    ...invalid.map(i => `${i.key}: ${i.message}`),
    'Use the waitroom-setup skill to open the local credential form. Agents can start it with node scripts/setup-ui.mjs. Token/account instructions: cloud.md.',
    'Then run node scripts/setup.mjs --deploy.'
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  setup().then(code => { process.exitCode = code; }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
