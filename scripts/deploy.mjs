import { randomBytes } from 'node:crypto';
import { chmod, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Cloudflare, credentials, lockDeployment, readJSON, root, run, saveJSON, statePath, wrangler } from './lib.mjs';
import { provision, finalizeWorkerAccess } from './provision.mjs';
import { verify } from './verify.mjs';
import { loadConfiguration } from './configuration.mjs';
import { notificationConfig } from './notification-config.mjs';

process.umask(0o077);
async function main() {
  await loadConfiguration();
  const auth = credentials();
  const release = await lockDeployment();
  const secretsPath = resolve(root, '.deploy/secrets.json');
  try {
    // Complete local validation before making any account mutations.
    run('npm', ['run', 'check']);
    const state = await readJSON(statePath, {});
    const client = new Cloudflare(auth);
    const result = await provision({ client, env: process.env, state, save: s => saveJSON(statePath, s) });
    const base = await readJSON(resolve(root, 'wrangler.json'));
    const config = { ...base, name: state.worker_name, account_id: auth.account, main: '../src/index.ts',
      d1_databases: [{ binding: 'DB', database_name: state.database_name, database_id: state.database_id, migrations_dir: '../migrations' }],
      vars: { ...base.vars, WAITLIST_INSTALLATION_ID: state.installation_id, TURNSTILE_SITE_KEY: state.turnstile_site_key, TURNSTILE_HOSTNAMES: state.turnstile_hostnames.join(','), ACCESS_TEAM_DOMAIN: state.access_team_domain, ACCESS_AUD: state.access_aud, ADMIN_EMAILS: state.admin_emails }
    };
    delete config.$schema;
    const notifications = notificationConfig(process.env, state.api_base);
    if (notifications) { config.send_email = notifications.send_email; Object.assign(config.vars, notifications.vars); }
    if (state.custom_domain) config.routes = [{ pattern: state.custom_domain, custom_domain: true, zone_id: state.custom_domain_zone_id }];
    const configPath = resolve(root, '.deploy/wrangler.json');
    await saveJSON(configPath, config);
    const common = ['--config', configPath];
    if (result.existingWorker) {
      console.log('Saving a private database backup before applying migrations.');
      run(process.execPath, [resolve(root, 'scripts/database.mjs'), 'backup']);
    }
    wrangler(['d1', 'migrations', 'apply', 'DB', '--remote', ...common]);
    console.log('Publishing the service Worker.');
    wrangler(['deploy', ...common]);
    const currentSecrets = await client.api(`/accounts/${auth.account}/workers/scripts/${state.worker_name}/secrets`, { permission: 'Workers Scripts > Edit' });
    const secrets = { TURNSTILE_SECRET_KEY: result.secret };
    if (!currentSecrets.some(s => s.name === 'IP_HASH_SECRET')) secrets.IP_HASH_SECRET = randomBytes(32).toString('hex');
    await saveJSON(secretsPath, secrets); await chmod(secretsPath, 0o600);
    wrangler(['secret', 'bulk', secretsPath, ...common]);
    await unlink(secretsPath);
    if (process.env.ACCESS_MANUAL !== '1') {
      console.log('Attaching Access to this Worker; signup stays public and connector routes enforce their own read-only tokens.');
      await finalizeWorkerAccess({ client, state, save: s => saveJSON(statePath, s) });
    }
    state.deployed_at = new Date().toISOString(); await saveJSON(statePath, state);
    await verify(state);
    console.log(JSON.stringify({ api_url: state.api_base + '/v1/waitlist/:project', admin_url: state.api_base + '/admin/', mcp_url: state.api_base + '/mcp', connector_api_url: state.api_base + '/v1/connector/subscribers', worker_name: state.worker_name, d1_database_id: state.database_id, turnstile_site_key: state.turnstile_site_key, access_application_id: state.access_application_id, access_policy_id: state.access_policy_id, estimated_monthly_cost: '$0 within Cloudflare Free limits' }, null, 2));
  } finally {
    await unlink(secretsPath).catch(() => {});
    await release();
  }
}
main().catch(e => { console.error(e.message); process.exitCode = 1; });
