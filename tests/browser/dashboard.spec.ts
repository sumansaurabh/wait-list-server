import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

test.beforeEach(async ({ page }) => {
  const projects = [{ slug: 'orbit', name: 'Orbit', description: 'A better way to work', allowed_origins: ['https://example.com'], metadata: { category: 'productivity' }, status: 'active', signup_count: 2 }, { slug: 'fieldnotes', name: 'Fieldnotes', description: '', allowed_origins: ['https://notes.example.com'], metadata: {}, status: 'active', signup_count: 0 }];
  const subscribers = [{ id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', project: 'orbit', name: 'Alex Morgan', email: 'alex@example.com', source: '/launch', origin: 'https://example.com', metadata: { ref: 'friend' }, created_at: '2026-12-08T04:00:00.000Z' }, { id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', project: 'orbit', name: '<script>alert(1)</script>', email: 'jamie@example.com', source: '/home', origin: 'https://example.com', metadata: {}, created_at: '2026-12-07T04:00:00.000Z' }];
  await page.context().grantPermissions(['clipboard-write', 'clipboard-read']);
  await page.route('https://preview.waitroom.test/**', async route => {
    const req = route.request(); const url = new URL(req.url()); const path = url.pathname;
    const json = (value: unknown, status = 200) => route.fulfill({ status, json: value });
    if (path === '/admin/') return route.fulfill({ body: await readFile(resolve('src/ui/index.html')), contentType: 'text/html', headers: { 'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'" } });
    if (path === '/admin/styles.css') return route.fulfill({ body: await readFile(resolve('src/ui/styles.css')), contentType: 'text/css' });
    if (path === '/admin/dashboard.js') return route.fulfill({ body: await readFile(resolve('src/ui/dashboard.txt')), contentType: 'text/javascript' });
    if (path === '/admin/api/config') return json({ api_base: url.origin, turnstile_site_key: 'public-site-key', turnstile_hostnames: ['example.com'] });
    if (path === '/admin/api/notifications') return json({ enabled: true, recipient: 'owner@example.com', sender: 'waitlist@notify.example.com', pending: 0, failed: 0 });
    if (path === '/admin/api/notifications/test' && req.method() === 'POST') return json({ status: 'sent' }, 202);
    if (path === '/admin/api/stats') return json({ subscribers: subscribers.length, active_projects: projects.filter(p => p.status === 'active').length, projects: projects.length });
    if (path === '/admin/api/projects' && req.method() === 'GET') return json({ projects, next: null });
    if (path === '/admin/api/projects' && req.method() === 'POST') { const p = req.postDataJSON(); projects.push({ ...p, status: 'active', signup_count: 0 }); return json(p, 201); }
    if (path.startsWith('/admin/api/projects/') && req.method() === 'PATCH') { const p = projects.find(p => p.slug === path.split('/').pop()); Object.assign(p!, req.postDataJSON()); return json(p); }
    if (path === '/admin/api/subscribers') return json({ subscribers: subscribers.filter(s => (!url.searchParams.has('project') || s.project === url.searchParams.get('project')) && (!url.searchParams.has('q') || (s.name + s.email).toLowerCase().includes(url.searchParams.get('q')!.toLowerCase()))), next_cursor: null });
    if (path === '/admin/api/subscribers/export') {
      if (url.searchParams.get('format') === 'json') return json(subscribers);
      return route.fulfill({ contentType: 'text/csv', body: 'id,email\r\n1,alex@example.com\r\n' });
    }
    if (path.startsWith('/admin/api/subscribers/') && req.method() === 'DELETE') { const index = subscribers.findIndex(s => s.id === path.split('/').pop()); if (index >= 0) subscribers.splice(index, 1); return route.fulfill({ status: 204 }); }
    return json({ error: 'Not found' }, 404);
  });
});

test('renders responsive dashboard and safely displays subscriber text', async ({ page }, testInfo) => {
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto('/admin/'); await expect(page.getByRole('heading', { name: 'All subscribers' })).toBeVisible();
  await expect(page.locator('#total-count')).toHaveText('2'); await expect(page.getByRole('button', { name: '<script>alert(1)</script>', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('dashboard.png'), fullPage: true });
  expect(errors).toEqual([]);
});
test('creates, configures and archives projects, and shows integration', async ({ page }) => {
  await page.goto('/admin/'); await page.getByRole('button', { name: 'New project' }).click();
  const dialog = page.locator('#project-dialog'); await dialog.getByLabel('Name', { exact: true }).fill('New idea'); await dialog.getByLabel('Project slug').fill('new-idea'); await dialog.getByLabel('Allowed frontend origins').fill('https://example.com');
  await dialog.getByRole('button', { name: 'Save project' }).click(); await expect(page.getByRole('heading', { name: 'New idea' })).toBeVisible();
  await page.getByRole('button', { name: 'Integration ↗' }).click(); await expect(page.locator('#endpoint')).toHaveValue('https://preview.waitroom.test/v1/waitlist/new-idea'); await expect(page.locator('#snippet')).toContainText('waitlist-new-idea');
  await page.locator('#integration-dialog').getByRole('button', { name: 'Close', exact: true }).click(); await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await dialog.getByRole('combobox', { name: 'Status', exact: true }).selectOption('archived'); await dialog.getByRole('button', { name: 'Save project' }).click(); await expect(page.locator('#view-label')).toContainText('ARCHIVED');
});
test('searches, opens details, exports and deletes a subscriber', async ({ page }) => {
  await page.goto('/admin/'); await page.getByPlaceholder('Search name or email…').fill('Alex'); await page.getByRole('button', { name: 'Apply', exact: true }).click(); await expect(page.locator('#subscribers tr')).toHaveCount(1);
  await page.getByRole('button', { name: 'Alex Morgan', exact: true }).click(); await expect(page.locator('#subscriber-detail')).toContainText('friend'); await page.locator('#subscriber-dialog').getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Export ↓' }).click(); const download = page.waitForEvent('download'); await page.getByRole('button', { name: 'Download JSON' }).click(); expect((await download).suggestedFilename()).toMatch(/\.json$/);
  await page.locator('#export-dialog').getByRole('button', { name: 'Close', exact: true }).click(); page.once('dialog', dialog => dialog.accept()); await page.getByRole('button', { name: 'Delete alex@example.com' }).click(); await expect(page.locator('#subscribers tr')).toHaveCount(0);
});
test('shows email configuration and sends a test notification', async ({ page }) => {
  await page.goto('/admin/'); await page.getByRole('button', { name: 'Email alerts', exact: true }).click();
  const dialog = page.locator('#notification-dialog'); await expect(dialog).toContainText('owner@example.com');
  await dialog.getByRole('button', { name: 'Send test email', exact: true }).click();
  await expect(dialog).toContainText('Test email accepted for delivery');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click(); await expect(dialog).not.toBeVisible();
});
