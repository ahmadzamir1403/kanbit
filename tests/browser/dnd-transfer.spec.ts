import { test, expect, type Page } from '@playwright/test';

async function mouseDragStart(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= 20; i++) {
    await page.mouse.move(
      from.x + ((to.x - from.x) * i) / 20,
      from.y + ((to.y - from.y) * i) / 20,
    );
    await page.waitForTimeout(20);
  }
  // Let dnd-kit re-measure drop targets and settle the hover state before asserting/ending.
  await page.waitForTimeout(200);
  await page.mouse.move(to.x + 1, to.y + 1, { steps: 2 });
  await page.waitForTimeout(200);
}

async function scrollColumnTo(page: Page, columnLabel: string, scrollTop: number) {
  await page.evaluate(
    ([label, top]) => {
      const scroller = document.querySelector(
        `section[aria-label="${label}"] [data-column-scroll]`,
      ) as HTMLElement | null;
      if (scroller) scroller.scrollTop = top;
    },
    [columnLabel, scrollTop],
  );
  await page.waitForTimeout(200);
}

test('drop on same-owner repo group transfers the issue into that repo group', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto('/');
  await page.getByRole('button', { name: 'Mine', exact: true }).click();
  await page.waitForSelector('[data-issue-id="iss-409"]');
  await page.waitForTimeout(400);

  const coords = await page.evaluate(() => {
    const card = document.querySelector('[data-issue-id="iss-409"]')!.getBoundingClientRect();
    const header = document
      .querySelector(
        'section[aria-label="In review column"] section[aria-label="Utopiaspace/ops-development issues"]',
      )!
      .getBoundingClientRect();
    return {
      from: { x: card.left + card.width / 2, y: card.top + card.height / 2 },
      to: { x: header.left + header.width / 2, y: header.top + header.height / 2 },
    };
  });

  await mouseDragStart(page, coords.from, coords.to);
  await expect(
    page.locator(
      'section[aria-label="In review column"] section[aria-label="Utopiaspace/ops-development issues"]',
    ),
  ).toContainText('Drop to transfer');
  await expect(page.getByText('Transfer to Utopiaspace/ops-development')).toBeVisible();
  await page.mouse.up();

  const dialog = page.getByRole('dialog', { name: 'Transfer issue to another repository' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('option', { name: 'Utopiaspace/ops-development' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(dialog).toContainText('GitHub moves the existing issue; status is preserved.');
  await dialog.getByRole('button', { name: 'Transfer issue', exact: true }).click();

  await expect(dialog).toBeHidden();
  await expect(page.getByText('Issue transferred')).toBeVisible();

  // The transferred issue now lives under ops-development (still in Todo, preserving status).
  await scrollColumnTo(page, 'Todo column', 0);
  const todo = page.locator('section[aria-label="Todo column"]');
  await expect(todo.locator('[data-issue-id="iss-409"]')).toHaveAttribute(
    'data-repo-full-name',
    'Utopiaspace/ops-development',
  );
  await expect(
    todo.locator('section[aria-label="Utopiaspace/ops-development issues"]'),
  ).toBeAttached();
  await expect(
    page.locator('[data-sidebar-repo-id="repo-sales-module"] button').first(),
  ).toHaveText(/sales-module\s*3/);
  await expect(
    page.locator('[data-sidebar-repo-id="repo-ops-dev"] button').first(),
  ).toHaveText(/ops-development\s*4/);
  expect(errors).toEqual([]);
});

test('drop on a cross-owner sidebar repo copies the issue and closes the original', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto('/');
  await page.waitForSelector('[data-issue-id="iss-412"]');
  await page.waitForTimeout(400);

  const coords = await page.evaluate(() => {
    const card = document.querySelector('[data-issue-id="iss-412"]')!.getBoundingClientRect();
    const repo = document.querySelector('[data-sidebar-repo-id="repo-sync-engine"]')!.getBoundingClientRect();
    return {
      from: { x: card.left + card.width / 2, y: card.top + card.height / 2 },
      to: { x: repo.left + repo.width / 2, y: repo.top + repo.height / 2 },
    };
  });

  await mouseDragStart(page, coords.from, coords.to);
  await expect(page.getByText('Transfer to acme-labs/sync-engine')).toBeVisible();
  await expect(
    page.locator('[data-sidebar-repo-id="repo-sync-engine"]').getByRole('button').first(),
  ).toHaveAttribute('title', /Drop to transfer #412 to acme-labs\/sync-engine/);
  await page.mouse.up();

  const dialog = page.getByRole('dialog', { name: 'Transfer issue to another repository' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('option', { name: 'acme-labs/sync-engine' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(dialog).toContainText('Other owners (creates copy & closes original)');
  await expect(dialog).toContainText('closes Utopiaspace/sales-module#412');
  await expect(dialog).toContainText('Original issue is closed automatically.');
  await dialog.getByRole('button', { name: 'Transfer issue', exact: true }).click();

  await expect(dialog).toBeHidden();
  await expect(page.getByText('Issue moved & original closed')).toBeVisible();

  // The original is closed and leaves the open board.
  const todo = page.locator('section[aria-label="Todo column"]');
  await expect(todo.locator('[data-issue-id="iss-412"]')).toHaveCount(0);
  await expect(page.locator('[data-issue-id="iss-412"]')).toHaveCount(0);

  // A copy now lives in the destination repo group, in the same Todo column.
  await scrollColumnTo(page, 'Todo column', 0);
  const movedCard = todo.locator('[data-issue-id^="iss-moved-"]');
  await expect(movedCard).toHaveCount(1);
  await expect(movedCard).toHaveAttribute('data-repo-full-name', 'acme-labs/sync-engine');
  await expect(movedCard).toContainText('Fix webhook retry backoff on Stripe invoice bursts');
  await expect(
    todo.locator('section[aria-label="acme-labs/sync-engine issues"]'),
  ).toBeAttached();
  // The original was pinned, so the pin must follow the new copy (and not dangle on the closed original).
  await expect(
    page.getByRole('region', { name: 'Pinned issues' }),
  ).toContainText('Fix webhook retry backoff on Stripe invoice bursts');

  // Sidebar counts reflect the move.
  await expect(
    page.locator('[data-sidebar-repo-id="repo-sales-module"] button').first(),
  ).toHaveText(/sales-module\s*3/);
  await expect(
    page.locator('[data-sidebar-repo-id="repo-sync-engine"] button').first(),
  ).toHaveText(/sync-engine\s*3/);

  // The closed original is available in Recently closed.
  await page.getByRole('button', { name: /Recently closed/ }).first().click();
  const drawer = page.getByRole('complementary', { name: 'Recently closed issues' });
  await expect(drawer).toBeVisible();
  await expect(drawer).toContainText('Utopiaspace/sales-module');
  await expect(drawer).toContainText('#412');
  await expect(drawer).toContainText('Fix webhook retry backoff on Stripe invoice bursts');
  expect(errors).toEqual([]);
});

test('dropping on another column still moves status without opening the transfer dialog', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto('/');
  await page.getByRole('button', { name: 'Mine', exact: true }).click();
  await page.waitForSelector('[data-issue-id="iss-409"]');
  await page.waitForTimeout(400);

  const coords = await page.evaluate(() => {
    const card = document.querySelector('[data-issue-id="iss-409"]')!.getBoundingClientRect();
    const column = document.querySelector('section[aria-label="In review column"]')!.getBoundingClientRect();
    return {
      from: { x: card.left + card.width / 2, y: card.top + card.height / 2 },
      to: { x: column.left + column.width / 2, y: column.top + 20 },
    };
  });

  await mouseDragStart(page, coords.from, coords.to);
  await page.mouse.up();
  await page.waitForTimeout(400);

  await expect(
    page.getByRole('dialog', { name: 'Transfer issue to another repository' }),
  ).toHaveCount(0);
  await expect(
    page.locator(
      'section[aria-label="In review column"] [data-issue-id="iss-409"]',
    ),
  ).toBeAttached();
  expect(errors).toEqual([]);
});

test('empty columns expand on drag and reveal pin and close targets', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Mine', exact: true }).click();
  const card = page.locator('[data-issue-id="iss-409"]');
  await expect(card).toBeVisible();
  await page.getByPlaceholder(/Filter by title/).fill('multi-currency');
  const empty = page.getByLabel('In progress column', { exact: true });
  await expect(empty).toContainText('No issues');
  await expect(empty).toHaveCSS('width', '200px');
  await expect(page.getByText('Drop to pin')).toBeHidden();
  const source = (await card.boundingBox())!;
  const target = (await empty.boundingBox())!;
  await mouseDragStart(page,
    { x: source.x + 80, y: source.y + 45 },
    { x: target.x + 100, y: target.y + 80 },
  );
  await expect(page.getByText('Drop to pin')).toBeVisible();
  await expect(page.getByText('Drop to close')).toBeVisible();
  await expect.poll(async () => (await empty.boundingBox())!.width).toBeGreaterThanOrEqual(380);
  await page.mouse.up();
  await expect(empty.locator('[data-issue-id="iss-409"]')).toBeVisible();
  await expect(page.getByText('Drop to close')).toBeHidden();
});

test('toolbar drop targets pin immediately and confirm before closing', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Mine', exact: true }).click();
  const card = page.locator('[data-issue-id="iss-409"]');
  await expect(card).toBeVisible();
  for (const label of ['Drop to pin', 'Drop to close']) {
    const source = (await card.boundingBox())!;
    await page.mouse.move(source.x + 80, source.y + 45);
    await page.mouse.down();
    await page.mouse.move(source.x + 80, source.y + 25, { steps: 5 });
    const target = page.getByText(label, { exact: true });
    await expect(target).toBeVisible();
    await target.hover();
    await page.mouse.up();
    if (label === 'Drop to pin') {
      await expect(page.getByLabel('Pinned issues', { exact: true })).toContainText('multi-currency');
    } else {
      await expect(page.getByRole('dialog', { name: 'Verify issue closure' })).toBeVisible();
      await page.getByLabel('Cancel issue closure').click();
      await expect(card).toBeVisible();
    }
  }
});

test('drag preview trails pointer motion, settles and respects reduced motion', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Mine', exact: true }).click();
  const card = page.locator('[data-issue-id="iss-409"]');
  await expect(card).toBeVisible();
  for (const reducedMotion of ['no-preference', 'reduce'] as const) {
    await page.emulateMedia({ reducedMotion });
    const box = (await card.boundingBox())!;
    await page.mouse.move(box.x + 35, box.y + 35);
    await page.mouse.down();
    await page.mouse.move(box.x + 65, box.y + 35, { steps: 3 });
    const preview = page.locator('.drag-preview');
    await expect(preview).toBeVisible();
    await page.mouse.move(box.x + 190, box.y + 35, { steps: 4 });
    if (reducedMotion === 'no-preference') {
      await expect(preview).not.toHaveCSS('transform', 'none');
    }
    await expect(preview).toHaveCSS('transform', 'none');
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(preview).toHaveCount(0);
  }
});
