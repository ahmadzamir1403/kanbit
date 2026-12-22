import { test, expect } from '@playwright/test';
test('board, selection, AI review, and transfer cancellation', async ({page})=>{
  const errors:string[]=[]; page.on('pageerror',e=>errors.push(e.message));
  await page.goto('/');
  const cards=page.locator('[data-issue-id]'); await expect(cards.first()).toBeVisible();
  await cards.first().click({modifiers:['Control']});
  await expect(page.getByRole('region',{name:'Bulk actions'})).toBeVisible();
  await page.keyboard.press('Escape');
  await cards.first().click({button:'right'});
  await page.getByRole('menuitem',{name:/Copy for AI/}).click();
  await expect(page.getByRole('dialog',{name:'Review AI brief'})).toBeVisible();
  await expect(page.getByLabel('Markdown brief preview')).toContainText('');
  await page.getByLabel('Close AI brief dialog').click();
  await page.locator('[data-issue-id="iss-409"]').click({button:'right'});
  await page.getByRole('menuitem',{name:/Transfer to another repo/}).click();
  const transferDialog = page.getByRole('dialog',{name:'Transfer issue to another repository'});
  await expect(transferDialog).toBeVisible();
  await expect(transferDialog).toContainText('Other owners (creates copy & closes original)');
  await transferDialog.getByRole('option',{name:'acme-labs/sync-engine'}).click();
  await expect(transferDialog).toContainText('Cross-owner move:');
  await expect(transferDialog).toContainText('Original issue is closed automatically.');
  await page.getByRole('button',{name:'Cancel',exact:true}).click();
  await page.getByRole('button',{name:/Today/}).first().click();
  await expect(page.getByRole('heading',{name:'Today',exact:true})).toBeVisible();
  await expect(page.getByTestId('update-notice')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('pasting an image keeps the comment and caret above the attachment', async ({ page }) => {
  await page.goto('/');
  await page.locator('[data-issue-id]').first().click();
  const editor = page.getByPlaceholder('Write a public GitHub comment...');
  await editor.fill('Before after');
  await editor.evaluate((el: HTMLTextAreaElement) => {
    el.setSelectionRange(6, 6);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File(['image'], 'test.png', { type: 'image/png' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  });
  await expect(editor).toHaveValue(/^Before after\n!\[test.png\]\(data:image\/png;/);
  await page.keyboard.type(' and');
  await expect(editor).toHaveValue(/^Before and after\n!\[test.png\]/);
});

test('the board adapts to the inspector without losing the draft', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1056 });
  await page.goto('/');
  const sidebar = page.getByLabel('Workspace navigation');
  const inspector = page.locator('.issue-inspector');
  const editor = page.getByLabel('New public GitHub comment');
  await page.locator('[data-issue-id]').first().click();
  await expect(sidebar).toHaveCSS('width', '200px');
  await expect(inspector).toHaveCSS('width', '520px');
  await expect(inspector.locator('.gh-markdown').first()).toHaveCSS('font-size', '15px');
  const draft = 'Draft line\n'.repeat(5);
  const initialHeight = (await editor.boundingBox())!.height;
  await editor.fill(draft);
  await expect.poll(async () => (await editor.boundingBox())!.height).toBeGreaterThan(initialHeight);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(sidebar).toBeHidden();
  await expect(page.getByLabel('Todo column')).toHaveCSS('min-width', '380px');
  await page.getByLabel('Expand issue inspector').click();
  await expect(inspector).toHaveCSS('width', '1440px');
  await page.keyboard.press('Escape');
  await expect(inspector).toHaveCSS('width', '520px');
  await expect(editor).toHaveValue(draft);
  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  await expect(page.getByLabel('Filter by assignee')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(editor).toHaveValue(draft);
  await page.getByRole('button', { name: 'Closed', exact: true }).click();
  await expect(page.getByLabel('Recently closed issues', { exact: true })).toBeVisible();
  await page.getByLabel('Close recently closed drawer').click();
  await page.getByLabel('Close issue inspector').click();
  await expect(sidebar).toBeVisible();
});

test('new issue indicators follow creation, grouping and opening', async ({ page }) => {
  await page.goto('/');
  const banner = page.getByRole('region', { name: 'New issues' });
  await expect(page.locator('[data-issue-id]').first()).toBeVisible();
  await expect(banner).toBeHidden();
  const title = 'Invoice export skips orders paid in two currencies';
  await page.getByLabel('Create new issue').click();
  await page.locator('#create-issue-title-input').fill(title);
  await page.getByRole('button', { name: 'Create issue', exact: true }).click();
  await expect(banner).toContainText(title);
  const fresh = page.locator('[data-new-issue="true"]').filter({ hasText: title });
  await expect(fresh).toBeVisible();
  const group = page.getByRole('region', { name: 'Utopiaspace/sales-module issues', exact: true }).filter({ hasText: '1 new' }).first();
  await group.locator('button[aria-expanded]').click();
  await expect(group).toContainText('1 new');
  await expect(fresh).toBeHidden();
  await page.getByRole('radio', { name: 'Flat' }).click();
  await expect(fresh).toBeVisible();
  await banner.getByRole('button', { name: /1 new issue/ }).click();
  await expect(page.locator('.issue-inspector')).toContainText(title);
  await expect(banner).toBeHidden();
  await expect(fresh).toHaveCount(0);
});

test('marking new issues seen persists without clearing unread comments', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => localStorage.setItem('kanbit:issue-reads:v1', JSON.stringify({
    since: Date.now() - 5 * 86400000, seen: {},
  })));
  await page.reload();
  const banner = page.getByRole('region', { name: 'New issues' });
  await expect(banner).toBeVisible();
  const unread = page.locator('[data-issue-id] [title*="new comment"]').first();
  await expect(unread).toBeVisible();
  await banner.getByText('Mark all seen').click();
  await expect(banner).toBeHidden();
  await page.reload();
  await expect(unread).toBeVisible();
  await expect(banner).toBeHidden();
  await expect(page.locator('[data-new-issue="true"]')).toHaveCount(0);
});

test('workspace animations follow the system motion preference', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/');
  await page.locator('[data-issue-id]').first().click();
  const inspector = page.locator('.issue-inspector');
  await expect(inspector).toHaveCSS('animation-name', 'panel-in');
  await page.getByLabel('Expand issue inspector').click();
  await expect(inspector).toHaveCSS('animation-name', 'pop-in');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(inspector).toHaveCSS('animation-name', 'none');
  await page.getByLabel('Restore issue inspector').click();
  await expect(inspector).toHaveCSS('animation-name', 'none');
  await expect(inspector.locator('.inspector-content')).toHaveCSS('animation-name', 'none');
});

test('Today and its sidebar count stay personal across board filters', async ({ page }) => {
  await page.goto('/');
  const today = page.getByRole('button', { name: /^Today/ });
  await page.getByPlaceholder(/Filter by title/).fill('multi-currency');
  await expect(page.locator('[data-issue-id]')).toHaveCount(1);
  await today.click();
  const list = page.getByRole('list', { name: 'Today attention items' });
  await expect(list).toContainText('Created by me');
  await expect(list).toContainText('Assigned to me');
  await expect(list).not.toContainText('multi-currency');
  await expect(today).toHaveText('Today' + await list.getByRole('listitem').count());
});

test('hover slides the timestamp left to reveal actions on the right in both views', async ({ page }) => {
  await page.goto('/');
  for (const mode of ['Grouped', 'Flat']) {
    await page.getByRole('radio', { name: mode }).click();
    const card = page.locator('[data-issue-id="iss-409"]');
    const actions = card.locator('.issue-actions');
    const time = card.locator('.issue-time');
    const rightEdgeGap = async () => {
      const stamp = (await time.boundingBox())!;
      const tools = (await actions.boundingBox())!;
      return tools.x + tools.width - (stamp.x + stamp.width);
    };
    await expect(actions).toHaveCSS('opacity', '0');
    await expect.poll(rightEdgeGap).toBeCloseTo(0, 0);
    await card.hover();
    await expect(actions).toHaveCSS('opacity', '1');
    await expect.poll(rightEdgeGap).toBeGreaterThan((await actions.boundingBox())!.width);
    await page.mouse.move(0, 0);
    await expect(actions).toHaveCSS('opacity', '0');
    await expect.poll(rightEdgeGap).toBeCloseTo(0, 0);
    await card.focus();
    await page.keyboard.press('Tab');
    await expect(actions.getByRole('button').first()).toBeFocused();
    await expect(actions).toHaveCSS('opacity', '1');
  }
});

test('Today opens drawers and confirms closure without leaving the view', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /^Today/ }).click();
  await page.getByRole('button', { name: 'Recently closed', exact: true }).click();
  await page.getByLabel('Close recently closed drawer').click();
  await page.getByRole('button', { name: /^Hidden/ }).click();
  await page.getByLabel('Close hidden issues drawer').click();
  const items = page.getByRole('list', { name: 'Today attention items' }).getByRole('listitem');
  await items.first().getByRole('button').first().click();
  const close = page.locator('.issue-inspector').getByRole('radio', { name: 'Closed', exact: true });
  await close.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await close.click();
  await dialog.getByRole('button', { name: 'Confirm close' }).click();
  await expect(page.locator('.issue-inspector')).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
});

test('a hidden issue can be closed from its inspector', async ({ page }) => {
  await page.goto('/');
  const card = page.locator('[data-issue-id="iss-409"]');
  await card.hover();
  await card.getByRole('button', { name: /Hide #409 locally/ }).click();
  await expect(card).toBeHidden();
  await page.getByRole('button', { name: /^Hidden/ }).click();
  const drawer = page.getByLabel('Hidden issues', { exact: true });
  const row = drawer.getByRole('listitem').filter({ hasText: '#409' });
  await row.getByRole('button').first().click();
  await page.locator('.issue-inspector').getByRole('radio', { name: 'Closed' }).click();
  await page.getByRole('button', { name: 'Confirm close' }).click();
  await expect(page.locator('.issue-inspector')).toBeHidden();
  await page.getByRole('button', { name: /^Hidden/ }).click();
  await expect(drawer.getByText('No hidden issues')).toBeVisible();
});
