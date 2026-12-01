import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';

/**
 * The entry nav rail is collapsed by default; its destinations
 * (`entry-nav-*`) only become interactable once the rail is expanded. The
 * expand affordance is the pinned Home tab's sidebar toggle in the workspace
 * tabs bar (#5517 removed the entry topbar) — it only renders on the Home
 * view; on any other entry view the pinned tab is a Home shortcut instead,
 * so this helper returns Home first when it needs to expand. Idempotent —
 * no-ops when the rail is already docked open.
 *
 * Both controls hang off the pinned entry tab while it is the ACTIVE
 * workspace tab (`WorkspaceTabsBar.tsx`: `isPinned && active`), so this only
 * works from an entry surface. Inside a project the pinned tab renders as a
 * plain Home tab button and neither testid exists — call it after returning
 * to the entry shell, not from a project workspace.
 */
export async function ensureRailOpen(page: Page): Promise<void> {
  const shell = page.locator('.entry');
  const alreadyOpen = await shell
    .evaluate((el) => el.classList.contains('entry--rail-open'))
    .catch(() => false);
  if (!alreadyOpen) {
    const toggle = page.getByTestId('workspace-home-rail-toggle');
    if (!(await toggle.isVisible().catch(() => false))) {
      const homeNav = page.getByTestId('workspace-home-nav');
      if (await homeNav.isVisible().catch(() => false)) {
        await homeNav.click();
      }
    }
    await expect(toggle).toBeVisible();
    await toggle.click();
  }
  await expect(page.locator('.entry')).toHaveClass(/entry--rail-open/);
  await expect(page.locator('.entry-nav-rail')).not.toHaveAttribute('aria-hidden', 'true');
}
