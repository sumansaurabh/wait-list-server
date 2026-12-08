import { randomUUID } from 'node:crypto';
import { assertFreeSubscriptions, hostnames } from './lib.mjs';

const permissions = {
  billing: 'Account > Billing > Read (only used to verify the free plan)',
  workers: 'Account > Workers Scripts > Edit (includes subdomain discovery)',
  d1: 'Account > D1 > Edit', turnstile: 'Account > Turnstile > Edit',
  apps: 'Account > Access: Apps and Policies > Edit',
  organization: 'Account > Access: Organizations, Identity Providers, and Groups > Edit'
};
export async function provision({ client, env, state, save, log = console.log }) {
  const base = `/accounts/${client.account}`;
  const workerName = env.WORKER_NAME || state.worker_name || 'central-waitlist';
  if (!/^[a-z][a-z0-9-]{0,49}$/.test(workerName)) throw new Error('WORKER_NAME must be 1–50 lowercase letters, digits, or hyphens and start with a letter.');
  if (state.account_id && state.account_id !== client.account) throw new Error('Deployment state belongs to a different account. Use its original account.');
  if (state.worker_name && state.worker_name !== workerName) throw new Error('WORKER_NAME differs from this installation. Use a separate checkout for a separate service.');
  const emails = (env.ADMIN_EMAILS || state.admin_emails || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  if (!emails.length || emails.length > 10 || emails.some(e => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))) throw new Error('Set ADMIN_EMAILS to your exact admin email(s), comma-separated (maximum 10). These addresses define the Access allowlist.');
  const requestedDomains = hostnames(env.TURNSTILE_HOSTNAMES);
  // All preflight calls are read-only. Billing access is mandatory: fail closed.
  const [subscriptions, subdomain, workers, databases, widgets] = await Promise.all([
    client.list(base + '/subscriptions', permissions.billing),
    client.api(base + '/workers/subdomain', { permission: permissions.workers }),
    client.list(base + '/workers/scripts', permissions.workers),
    client.list(base + '/d1/database', permissions.d1),
    client.list(base + '/challenges/widgets', permissions.turnstile)
  ]);
  assertFreeSubscriptions(subscriptions);
  if (!subdomain?.subdomain) throw new Error('Initialize your free workers.dev subdomain in Workers & Pages > Overview before rerunning. The script does not alter this account-wide setting.');
  const workerHost = `${workerName}.${subdomain.subdomain}.workers.dev`;
  const custom = env.CUSTOM_DOMAIN || state.custom_domain;
  if (custom && (hostnames(custom).length !== 1 || hostnames(custom)[0] !== custom)) throw new Error('CUSTOM_DOMAIN must be one lowercase DNS hostname.');
  if (state.custom_domain && custom !== state.custom_domain) throw new Error('Changing an existing custom domain requires a separate deliberate migration.');
  const hosts = [workerHost, ...(custom ? [custom] : [])];
  state.installation_id ||= randomUUID();
  state.schema_version = 1; state.account_id = client.account; state.worker_name = workerName;
  state.database_name ||= `${workerName}-db-${state.installation_id.slice(0, 8)}`;
  state.widget_name ||= `${workerName}-${state.installation_id}`;
  state.access_name ||= `${workerName}-admin-${state.installation_id}`;
  await save(state); // Record intent before creating any resources, so retries recover.

  const existingWorker = workers.find(w => w.id === workerName);
  if (existingWorker) {
    const settings = await client.api(base + `/workers/scripts/${workerName}/settings`, { permission: permissions.workers });
    if (!settings.bindings?.some(b => b.name === 'WAITLIST_INSTALLATION_ID' && b.text === state.installation_id)) throw new Error(`Worker name ${workerName} is already used by an unrelated resource. Choose another WORKER_NAME in a fresh checkout. No resource was overwritten.`);
  }
  let zoneId = env.CUSTOM_DOMAIN_ZONE_ID || state.custom_domain_zone_id;
  if (custom) {
    if (!/^[a-f0-9]{32}$/i.test(zoneId || '')) throw new Error('CUSTOM_DOMAIN_ZONE_ID is required for a custom domain (Zone > Workers Routes > Edit, Zone > Zone > Read, and DNS > Read).');
    const domains = await client.list(base + '/workers/domains', 'Workers Scripts > Edit and Workers Routes > Edit');
    if (domains.some(d => d.hostname === custom && d.service !== workerName)) throw new Error('The custom hostname belongs to another Worker. No change was made.');
    const zone = await client.api(`/zones/${zoneId}`, { permission: 'Zone > Zone > Read' });
    if (!(custom === zone.name || custom.endsWith('.' + zone.name))) throw new Error('CUSTOM_DOMAIN is outside CUSTOM_DOMAIN_ZONE_ID');
    const dns = await client.list(`/zones/${zoneId}/dns_records?name=${encodeURIComponent(custom)}`, 'Zone > DNS > Read');
    if (dns.length && !domains.some(d => d.hostname === custom && d.service === workerName)) throw new Error('The custom hostname has existing DNS records. Choose an unused hostname; this script will not replace unrelated DNS.');
  }

  // Access is configured before the Worker is published. Manual mode never mutates
  // account-wide organization or identity-provider settings.
  let access;
  if (env.ACCESS_MANUAL === '1') {
    if (!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(env.ACCESS_TEAM_DOMAIN || '') || !env.ACCESS_AUD) throw new Error('Manual Access requires ACCESS_TEAM_DOMAIN and ACCESS_AUD for an existing app protecting /admin on every service hostname.');
    access = { teamDomain: env.ACCESS_TEAM_DOMAIN, aud: env.ACCESS_AUD, id: env.ACCESS_APPLICATION_ID || 'manually-managed' };
  } else {
    access = await ensureAccess(client, base, state, hosts, emails, env, save);
  }
  let db = databases.find(d => d.name === state.database_name);
  if (state.database_id && db?.uuid !== state.database_id) throw new Error('Recorded D1 database is missing or its ID changed. Refusing to create a replacement; recover the database first.');
  if (!db) {
    log('Creating the service D1 database.');
    db = await client.api(base + '/d1/database', { method: 'POST', body: { name: state.database_name }, permission: permissions.d1 });
  }
  state.database_id = db.uuid; await save(state);
  let widget = widgets.find(w => w.name === state.widget_name);
  if (state.turnstile_site_key && widget?.sitekey !== state.turnstile_site_key) throw new Error('Recorded Turnstile widget is missing. Refusing to silently create a replacement.');
  if (!widget) {
    if (widgets.length >= 20) throw new Error('The account has reached the free Turnstile widget limit (20). No paid service was enabled.');
    const domains = [...new Set(requestedDomains.length ? requestedDomains : [workerHost])];
    if (domains.length > 10) throw new Error('Free Turnstile widgets allow at most 10 configured hostnames.');
    log('Creating the service Turnstile widget.');
    widget = await client.api(base + '/challenges/widgets', { method: 'POST', body: { name: state.widget_name, domains, mode: 'managed' }, permission: permissions.turnstile });
    state.turnstile_site_key = widget.sitekey; await save(state);
  } else {
    widget = await client.api(base + `/challenges/widgets/${widget.sitekey}`, { permission: permissions.turnstile });
    const domains = [...new Set([...widget.domains, ...requestedDomains])];
    if (domains.length > 10) throw new Error('Adding these hostnames exceeds the free Turnstile limit of 10/widget. No existing hostname was removed. Reuse a parent domain or manually adjust the service widget.');
    if (domains.length !== widget.domains.length) widget = await client.api(base + `/challenges/widgets/${widget.sitekey}`, { method: 'PUT', body: { name: state.widget_name, domains, mode: 'managed' }, permission: permissions.turnstile });
  }
  if (!widget.secret) throw new Error('Turnstile secret was not returned. Check Turnstile > Edit permission.');
  state.turnstile_site_key = widget.sitekey; state.turnstile_hostnames = widget.domains;
  state.access_application_id = access.id; state.access_aud = access.aud; state.access_team_domain = access.teamDomain;
  state.admin_emails = emails.join(','); state.worker_url = 'https://' + workerHost;
  if (custom) { state.custom_domain = custom; state.custom_domain_zone_id = zoneId; }
  state.api_base = custom ? 'https://' + custom : state.worker_url;
  await save(state);
  return { state, secret: widget.secret, existingWorker: !!existingWorker };
}

async function ensureAccess(client, base, state, hosts, emails, env, save) {
  let org;
  try { org = await client.api(base + '/access/organizations', { optional: true, permission: permissions.organization }); }
  catch (e) { throw new Error(e.message + ' Alternatively configure Access manually and set ACCESS_MANUAL=1, ACCESS_TEAM_DOMAIN and ACCESS_AUD.'); }
  if (!org) {
    if (!/^[a-z0-9-]{3,50}$/.test(env.ACCESS_TEAM_NAME || '')) throw new Error('No Zero Trust organization exists. Set ACCESS_TEAM_NAME to an available team name, or finish Zero Trust Free onboarding in the Cloudflare dashboard. No subscription is purchased by this script.');
    org = await client.api(base + '/access/organizations', { method: 'POST', body: { name: env.ACCESS_TEAM_NAME, auth_domain: env.ACCESS_TEAM_NAME + '.cloudflareaccess.com' }, permission: permissions.organization });
  }
  if (!/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(org.auth_domain || '')) throw new Error('Unexpected Access team domain');
  const [idps, policies, apps] = await Promise.all([
    client.list(base + '/access/identity_providers', permissions.organization),
    client.list(base + '/access/policies', permissions.apps),
    client.list(base + '/access/apps', permissions.apps)
  ]);
  let otp = idps.find(i => i.type === 'onetimepin');
  if (!otp) otp = await client.api(base + '/access/identity_providers', { method: 'POST', body: { name: state.access_name + '-otp', type: 'onetimepin', config: {} }, permission: permissions.organization });
  // Adding OTP does not edit existing identity providers or applications.
  state.access_idp_id = otp.id; await save(state);
  const policyBody = { name: state.access_name, decision: 'allow', include: emails.map(email => ({ email: { email } })), exclude: [], require: [], session_duration: '8h' };
  let policy = policies.find(p => p.name === state.access_name);
  if (state.access_policy_id && policy?.id !== state.access_policy_id) throw new Error('Recorded Access policy is missing. Restore it before rerunning.');
  if (!policy) policy = await client.api(base + '/access/policies', { method: 'POST', body: policyBody, permission: permissions.apps });
  else policy = await client.api(base + `/access/policies/${policy.id}`, { method: 'PUT', body: policyBody, permission: permissions.apps });
  state.access_policy_id = policy.id; await save(state);
  let app = apps.find(a => a.name === state.access_name);
  if (state.access_application_id && state.access_application_id !== 'manually-managed' && app?.id !== state.access_application_id) throw new Error('Recorded Access application is missing. Restore it before rerunning.');
  // Prevent exact-path/full-host collisions with unrelated Access apps.
  for (const other of apps.filter(a => a.id !== app?.id)) {
    const domains = [other.domain, ...(other.destinations || []).map(d => d.uri), ...(other.self_hosted_domains || [])].filter(Boolean);
    if (domains.some(d => hosts.some(h => d === h || d === h + '/admin' || d === h + '/*'))) throw new Error('An unrelated Access application already protects this hostname or admin path. It was left unchanged.');
  }
  const appBody = accessApplicationBody(state, hosts);
  app = await client.api(base + '/access/apps' + (app ? '/' + app.id : ''), { method: app ? 'PUT' : 'POST', body: appBody, permission: permissions.apps });
  if (!app.aud) throw new Error('Access application did not return its JWT audience.');
  state.access_application_id = app.id; await save(state);
  return { id: app.id, aud: app.aud, teamDomain: 'https://' + org.auth_domain };
}

function accessApplicationBody(state, hosts) {
  // Worker destinations also cover workers.dev without relying on hostname routing.
  // Cloudflare rejects combining a legacy domain with a Worker destination.
  const target = state.worker_id
    ? { destinations: [{ type: 'worker', worker_id: state.worker_id, overrides: ['/health', '/openapi.json', '/v1/waitlist/*', '/mcp', '/v1/connector/subscribers', '/v1/connector/projects', '/v1/connector/stats'].map(path_pattern => ({ behavior: 'public', path_pattern })) }] }
    : { domain: hosts[0] + '/admin', destinations: hosts.map(h => ({ type: 'public', uri: h + '/admin' })) };
  return { name: state.access_name, type: 'self_hosted', ...target, session_duration: '8h', auto_redirect_to_identity: true, allowed_idps: [state.access_idp_id], app_launcher_visible: false, policies: [{ id: state.access_policy_id, precedence: 1 }], http_only_cookie_attribute: true, same_site_cookie_attribute: 'lax' };
}

export async function finalizeWorkerAccess({ client, state, save }) {
  const base = `/accounts/${client.account}`;
  const worker = (await client.list(base + '/workers/scripts', permissions.workers)).find(w => w.id === state.worker_name);
  if (!/^[a-f0-9]{32}$/i.test(worker?.tag || '')) throw new Error('Published Worker did not return its resource ID.');
  const settings = await client.api(base + `/workers/scripts/${state.worker_name}/settings`, { permission: permissions.workers });
  if (!settings.bindings?.some(b => b.name === 'WAITLIST_INSTALLATION_ID' && b.text === state.installation_id)) throw new Error('Worker ownership mismatch while attaching Access.');
  const appPath = base + `/access/apps/${state.access_application_id}`;
  const app = await client.api(appPath, { permission: permissions.apps });
  if (app.name !== state.access_name || app.aud !== state.access_aud) throw new Error('Access ownership mismatch while attaching the Worker.');
  state.worker_id = worker.tag;
  await save(state);
  const updated = await client.api(appPath, { method: 'PUT', body: accessApplicationBody(state, []), permission: permissions.apps });
  if (updated.aud !== state.access_aud) throw new Error('Access audience changed unexpectedly. Rerun deployment to synchronize authentication.');
}
