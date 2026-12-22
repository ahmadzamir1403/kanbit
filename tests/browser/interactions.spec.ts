import { expect, test } from '@playwright/test';

test('linked PR actions require confirmation and the card toggles the inspector', async ({ page }) => {
  await page.goto('/');
  const card = page.locator('[data-issue-id="iss-412"]');
  await card.click();
  const actions = page.getByLabel('Actions for PR #418');
  await expect(page.getByText('Ready to merge')).toBeVisible();
  await actions.click();
  await page.keyboard.press('Escape');
  await expect(actions).toHaveAttribute('aria-expanded', 'false');
  for (const [choice, result] of [['Close PR', 'Closed'], ['Reopen PR', 'Open'], ['Squash and merge', 'Merged']]) {
    await actions.click();
    await page.getByRole('button', { name: choice, exact: true }).click();
    await page.getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect(page.getByLabel('Linked pull requests')).toContainText(result);
  }
  await card.click();
  await expect(page.locator('.issue-inspector')).toBeHidden();
});

test('hidden navigation peeks and retracts without changing the pinned layout', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Toggle sidebar').click();
  const nav = page.getByLabel('Workspace navigation');
  await expect(nav).toBeHidden();
  await page.mouse.move(2, 180);
  await expect(nav).toBeVisible();
  await nav.getByRole('button', { name: /^Today/ }).click();
  await expect(page.getByRole('heading', {name: 'Today', exact: true})).toBeVisible();
  await page.mouse.move(600, 200);
  await expect(nav).toBeHidden();
});

test('idle preview wakes on input and preserves the saved timeout', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Open workspace settings').click();
  await page.getByLabel('Idle animation', {exact: true}).selectOption('0');
  const workflow = page.getByLabel('Workflow and interactions');
  await workflow.getByRole('button', {name: 'Preview'}).click();
  const screen = page.getByRole('dialog', {name: 'Idle animation'});
  await expect(screen).toContainText('KANBIT');
  await page.keyboard.press('Escape');
  await expect(screen).toBeHidden();
  await expect(workflow).toBeVisible();
  await page.reload();
  await page.getByLabel('Open workspace settings').click();
  await expect(page.getByLabel('Idle animation', {exact: true})).toHaveValue('0');
});

test('dragging to the hidden edge exposes working repo targets', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Toggle sidebar').click();
  const card = page.locator('[data-issue-id="iss-412"]');
  await card.hover();
  await page.mouse.down();
  await page.mouse.move(4, 220, { steps: 15 });
  const repo = page.locator('[data-sidebar-repo-id="repo-sync-engine"]');
  await expect(repo).toBeVisible();
  await expect.poll(async () => (await repo.boundingBox())?.x).toBeGreaterThan(0);
  await repo.hover();
  await expect(page.getByText('Transfer to acme-labs/sync-engine')).toBeVisible();
  await page.mouse.up();
  await expect(page.getByRole('dialog', { name: 'Transfer issue to another repository' })).toBeVisible();
});

test('automatic idle animation repeats every ten seconds and wakes on click', async ({ page }) => {
  const start = new Date('2026-01-01T10:00:00Z');
  await page.clock.install({ time: start });
  await page.goto('/');
  await page.getByLabel('Open workspace settings').click();
  await page.getByLabel('Idle animation', {exact: true}).selectOption('1');
  await page.getByLabel('Close settings dialog').click();
  await page.clock.pauseAt(new Date(start.getTime() + 30000));
  await page.clock.fastForward(61000);
  const screen = page.getByRole('dialog', {name: 'Idle animation'});
  await expect(screen).toBeVisible();
  const scene = screen.locator('pre');
  await expect(scene).toContainText('-.-');
  const first = await scene.textContent();
  await page.clock.runFor(4200);
  await expect(scene).toContainText('o.o');
  await expect(scene).toContainText('>   <');
  const kitten = scene.getByText('o.o', { exact: false });
  const before = (await kitten.boundingBox())!.x;
  const cell = await scene.evaluate(el => el.getBoundingClientRect().width / 84);
  await page.clock.runFor(16);
  const delta = (await kitten.boundingBox())!.x - before;
  expect(delta).toBeGreaterThan(0);
  expect(delta).toBeLessThan(cell);
  await page.clock.runFor(5784);
  expect(await scene.textContent()).toBe(first);
  await page.mouse.down();
  await page.mouse.up();
  await expect(screen).toBeHidden();
});
