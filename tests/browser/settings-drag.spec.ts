import { expect, test } from '@playwright/test';

test('clearing the last tracked repository survives save, refresh and reselection', async ({ page }) => {
  await page.goto('/');
  const open = page.getByRole('button', { name: 'Open workspace settings' });
  await open.click();
  const repos = page.getByRole('region', { name: 'Tracked repositories' });
  const boxes = repos.getByRole('checkbox');
  const checked = repos.getByRole('checkbox', { checked: true });
  await repos.getByRole('button', { name: 'Clear all' }).click();
  await expect(checked).toHaveCount(0);
  await boxes.first().check();
  await expect(checked).toHaveCount(1);
  await boxes.first().uncheck();
  await expect(checked).toHaveCount(0);
  await page.getByRole('button', { name: 'Save settings' }).click();
  await open.click();
  await expect(checked).toHaveCount(0);
  await expect(repos.getByText(/^0 of .* active$/)).toBeVisible();
  const refresh = repos.getByRole('button', { name: 'Refresh repos & projects' });
  if (await refresh.isEnabled()) {
    await refresh.click();
    await expect(refresh).toBeEnabled();
    await expect(checked).toHaveCount(0);
  }
  await repos.getByRole('button', { name: 'Select all' }).first().click();
  await expect(checked).toHaveCount(await boxes.count());
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.locator('[data-issue-id]').first()).toBeVisible();
});

test('token help explains CLI sign-in and links to the installer without exposing the token', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Open workspace settings' }).click();
  const field = page.locator('#settings-pat-input');
  await expect(field).toHaveAttribute('type', 'password');
  await field.fill('test-input');
  await page.evaluate(() => {
    window.open = url => { document.body.dataset.opened = String(url); return null; };
  });
  await page.getByText('How to get a token').click();
  const guide = page.locator('details').filter({ hasText: 'How to get a token' });
  await expect(guide.locator('code')).toHaveText(['gh auth login', 'gh auth token']);
  await expect(guide).toContainText('Import gh auth token');
  await guide.getByRole('button', { name: 'GitHub CLI' }).click();
  await expect(page.locator('body')).toHaveAttribute('data-opened', 'https://cli.github.com/');
  await expect(field).toHaveValue('test-input');
});

test('only a stationary 0.5-second hold enables an external drop', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Mine', exact: true }).click();
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: async (text: string) => { document.body.dataset.copied = text; },
    } });
  });
  const card = page.locator('[data-issue-id="iss-409"]').first();
  await card.scrollIntoViewIfNeeded();
  const box = (await card.boundingBox())!;
  const x = box.x + 20, y = box.y + 20;
  const armed = page.locator('[data-external-drag]');
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 20, y);
  await expect(page.locator('.drag-preview')).toBeVisible();
  await page.waitForTimeout(600);
  await expect(armed).toHaveCount(0);
  await page.mouse.move(-10, y);
  await page.mouse.up();
  await expect(page.locator('.drag-preview')).toHaveCount(0);
  await expect(page.locator('body')).not.toHaveAttribute('data-copied');
  await card.evaluate(node => {
    node.addEventListener('pointerdown', event => {
      const observer = new MutationObserver(() => {
        if (!node.hasAttribute('data-external-drag')) return;
        node.setAttribute('data-elapsed', String(performance.now() - (event as PointerEvent).timeStamp));
        observer.disconnect();
      });
      observer.observe(node, { attributes: true, attributeFilter: ['data-external-drag'] });
    }, { once: true });
  });
  await page.mouse.move(x, y);
  await page.mouse.down();
  await expect(card).toHaveAttribute('data-holding', '');
  const wave = card.locator('.issue-hold');
  await expect(wave).toBeVisible();
  await expect(wave).toBeEmpty();
  const inset = () => wave.evaluate(layer => {
    const style = getComputedStyle(layer, '::before');
    return [style.left, style.top, style.right, style.bottom].map(value => parseFloat(value));
  });
  const initial = await inset();
  await page.waitForTimeout(100);
  const [left, top, right, bottom] = await inset();
  expect(left).toBeCloseTo(right, 1);
  expect(top).toBeCloseTo(bottom, 1);
  expect(left).toBeGreaterThan(0);
  expect(top).toBeGreaterThan(0);
  expect(left).toBeLessThan(initial[0]);
  expect(top).toBeLessThan(initial[1]);
  await expect(armed).toHaveCount(0);
  await expect(armed).toBeVisible({ timeout: 1800 });
  const elapsed = Number(await card.getAttribute('data-elapsed'));
  expect(elapsed).toBeGreaterThanOrEqual(500);
  expect(elapsed).toBeLessThan(600);
  await expect(wave).toHaveCount(0);
  expect(await card.boundingBox()).toEqual(box);
  await expect(page.locator('[data-external-preview]')).toBeVisible();
  const positions = () => page.locator('[data-board-scroll], [data-column-scroll]')
    .evaluateAll(nodes => nodes.map(node => [node.scrollLeft, node.scrollTop]));
  const before = await positions();
  await page.mouse.move(1438, 995, { steps: 10 });
  await page.mouse.wheel(300, 300);
  await page.waitForTimeout(300);
  expect(await positions()).toEqual(before);
  await page.mouse.move(1450, y);
  await page.mouse.up();
  await expect(page.locator('body')).toHaveAttribute('data-copied', /issues\/409 $/);
  await expect(armed).toHaveCount(0);
  await expect(card).toBeVisible();
});

test('Escape cancels pending and armed holds, and releasing inside leaves the issue in place', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Mine', exact: true }).click();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const card = page.locator('[data-issue-id="iss-409"]').first();
  await card.scrollIntoViewIfNeeded();
  const box = (await card.boundingBox())!;
  const original = await card.evaluate(node => node.closest('section[aria-label$="column"]')?.ariaLabel);
  const armed = page.locator('[data-external-drag]');
  for (const action of ['pending', 'armed', 'inside']) {
    await page.mouse.move(box.x + 20, box.y + 20);
    await page.mouse.down();
    await expect(card).toHaveAttribute('data-holding', '');
    if (action !== 'pending') await expect(armed).toBeVisible({ timeout: 2500 });
    if (action === 'inside') await page.mouse.move(1200, 400);
    else await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(card).not.toHaveAttribute('data-holding');
    await expect(armed).toHaveCount(0);
    expect(await card.evaluate(node => node.closest('section[aria-label$="column"]')?.ariaLabel)).toBe(original);
  }
});
