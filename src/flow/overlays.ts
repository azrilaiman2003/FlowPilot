import type { BrowserContext, Locator, Page } from "playwright-core";
import { COOKIE_NOTICE_CSS, selectors } from "./selectors.js";

/**
 * Real (trusted) click. When the normal click times out (minimized window throttles
 * Playwright's actionability wait) it falls back to a forced click.
 */
export async function clickRobust(target: Locator): Promise<void> {
  await target
    .first()
    .click({ timeout: 4000 })
    .catch(() => target.first().click({ force: true, timeout: 2000 }));
}

const COOKIE_NOTICE_STYLE_ID = "flowpilot-hide-cookie-notice";

/**
 * Hides Google's cookie notice, now and on every page this context loads, so it cannot take the clicks meant for
 * the composer under it. The notice only informs (its one button is "Understood"); hiding it answers nothing.
 */
const hiddenIn = new WeakSet<BrowserContext>();
export async function hideCookieNotice(page: Page): Promise<void> {
  const install = ({ id, css }: { id: string; css: string }) => {
    const add = () => {
      if (document.getElementById(id)) return;
      const style = document.createElement("style");
      style.id = id;
      style.textContent = css;
      (document.head ?? document.documentElement).append(style);
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", add);
    else add();
  };
  const arg = {
    id: COOKIE_NOTICE_STYLE_ID,
    css: `${COOKIE_NOTICE_CSS} { display: none !important; }`,
  };
  const context = page.context();
  if (!hiddenIn.has(context)) {
    await context.addInitScript(install, arg);
    hiddenIn.add(context);
  }
  await page.evaluate(install, arg).catch(() => undefined);
}

/**
 * Closes Radix layers and the settings popover and its menus (Angular CDK) with Escape, and other Angular CDK overlays
 * by clicking their backdrop.
 */
export async function dismissOverlays(page: Page): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    if (
      !(await selectors.radixLayer
        .locate(page)
        .or(selectors.settingsLayer.locate(page))
        .first()
        .isVisible()
        .catch(() => false))
    )
      break;
    await page.keyboard.press("Escape").catch(() => undefined);
    await page.waitForTimeout(250);
  }
  for (let i = 0; i < 3; i += 1) {
    const backdrop = selectors.cdkBackdrop.locate(page).last();
    if (!(await backdrop.isVisible().catch(() => false))) return;
    await backdrop.click({ force: true, position: { x: 1, y: 1 } }).catch(() => undefined);
    await page.waitForTimeout(300);
  }
}
