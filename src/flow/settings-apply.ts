import type { Locator, Page } from "playwright-core";
import { FlowPilotError } from "../core/errors.js";
import type { JobRequest } from "../core/schemas.js";
import { t } from "../i18n/index.js";
import { clickRobust, dismissOverlays } from "./overlays.js";
import {
  RATIO_ICON,
  chipLabelRe,
  durationChips,
  modeButton,
  outputChip,
  ratioChip,
  ratioMenuItem,
  resolutionChips,
  resolutionLabel,
  selectors,
  subModeChip,
} from "./selectors.js";
import {
  openModelMenu,
  openSettings,
  parseCredits,
  parseModelItem,
  readAspectRatio,
  readModelMenu,
  readSettingsTrigger,
  type TriggerSettings,
} from "./settings-read.js";

export interface WantedSettings {
  mode: "video" | "image";
  model?: string;
  ratio?: string;
  outputs: number;
  resolution?: string;
  durationSec?: number;
}

/** Flow's "Agent" mode hides the classic settings popover; turn it off if it is on. */
export async function ensureClassicComposer(page: Page): Promise<void> {
  // The open Agent side panel replaces the composer (and its toggle): close it first.
  const panel = selectors.agentPanel.locate(page).first();
  if (await panel.isVisible().catch(() => false)) {
    await clickRobust(selectors.agentPanelClose.locate(page).first());
    await selectors.agentToggle
      .locate(page)
      .first()
      .waitFor({ state: "visible", timeout: 5000 })
      .catch(() => undefined);
    if (await panel.isVisible().catch(() => false)) {
      throw new FlowPilotError("agent_mode_on", "flow.gen.agentModeOn");
    }
  }
  const toggle = selectors.agentToggle.locate(page).first();
  const pressed = () => toggle.getAttribute("aria-pressed", { timeout: 1000 }).catch(() => null);
  if ((await pressed()) !== "true") return;
  await clickRobust(toggle);
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if ((await pressed()) === "false") return;
    await page.waitForTimeout(200);
  }
  throw new FlowPilotError("agent_mode_on", "flow.gen.agentModeOn");
}

export const sameModel = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

/** Lists the requested settings that the page does not show; empty when all match. */
export function diffSettings(wanted: WantedSettings, actual: TriggerSettings): string[] {
  const rows: [string, string | number | undefined, string | number | undefined][] = [
    ["mode", wanted.mode, actual.mode],
    ["ratio", wanted.ratio, actual.ratio],
    ["outputs", wanted.outputs, actual.outputs],
    ["resolution", wanted.resolution, actual.resolution],
    ["duration", wanted.durationSec, actual.durationSec],
  ];
  const diffs = rows
    .filter(([, want, got]) => want !== undefined && want !== got)
    .map(([field, want, got]) => ({ field, wanted: want ?? "", actual: got ?? "none" }));
  if (wanted.model && !(actual.model && sameModel(wanted.model, actual.model))) {
    diffs.push({ field: "model", wanted: wanted.model, actual: actual.model ?? "none" });
  }
  return diffs.map((d) => t("flow.gen.settingsMismatch", d));
}

const notApplied = (details: string) =>
  new FlowPilotError("settings_not_applied", "flow.gen.settingsNotApplied", { details });

const exact = (chips: Locator, text: string) => chips.filter({ hasText: chipLabelRe(text) });

/** Error for a requested option that the current Flow UI does not offer. */
export function optionNotAvailable(field: string, wanted: string, offered: string[]) {
  return new FlowPilotError("option_not_available", "flow.gen.optionNotAvailable", {
    field,
    wanted,
    offered: offered.length > 0 ? offered.join(", ") : t("flow.gen.noneOffered"),
  });
}

const usable = async (target: Locator): Promise<boolean> =>
  (await target
    .first()
    .isVisible()
    .catch(() => false)) &&
  (await target
    .first()
    .isEnabled()
    .catch(() => false));

async function visibleTexts(chips: Locator): Promise<string[]> {
  const texts = await chips.filter({ visible: true }).allTextContents();
  return [...new Set(texts.map((s) => s.trim()))];
}

const isChecked = async (target: Locator) =>
  (await target.getAttribute("aria-checked").catch(() => null)) === "true" ||
  (await target.getAttribute("aria-pressed").catch(() => null)) === "true";

/**
 * Turns the video "Frames" input mode on or off. Flow shows either a Frames/Ingredients pair of
 * radios or a single Frames toggle (verified live); both are handled.
 */
async function setFramesMode(page: Page, on: boolean): Promise<void> {
  const frames = subModeChip(page, "frames").first();
  if (!(await usable(frames))) {
    if (on) throw optionNotAvailable("input mode", "frames", []);
    return;
  }
  if ((await isChecked(frames)) === on) return;
  const ingredients = subModeChip(page, "ingredients").first();
  await clickRobust(!on && (await usable(ingredients)) ? ingredients : frames);
  await page.waitForTimeout(400);
  if ((await isChecked(frames)) !== on) {
    throw optionNotAvailable("input mode", on ? "frames" : "ingredients", []);
  }
}

/** Clicks `target` if it is present and enabled; otherwise throws `option_not_available`. */
async function pick(
  page: Page,
  field: string,
  wanted: string,
  target: Locator,
  offered: Locator | (() => Promise<string[]>),
): Promise<void> {
  const fail = async () => {
    const list = await (typeof offered === "function" ? offered() : visibleTexts(offered)).catch(
      () => [],
    );
    await dismissOverlays(page).catch(() => undefined);
    return optionNotAvailable(field, wanted, list);
  };
  if (!(await usable(target))) throw await fail();
  try {
    await clickRobust(target);
  } catch {
    throw await fail();
  }
  await page.waitForTimeout(400);
}

async function readModelName(page: Page): Promise<string> {
  return parseModelItem((await selectors.modelDropdown.locate(page).first().textContent()) ?? "")
    .name;
}

/**
 * Selects `wanted`. When it is gone and a replacement is allowed, selects the next version of the same
 * family and returns it; otherwise throws, listing what Flow offers.
 */
async function chooseModel(
  page: Page,
  wanted: string,
  allowReplacement: boolean,
): Promise<{ replaced?: string }> {
  if (sameModel(await readModelName(page), wanted)) return {};
  await openModelMenu(page);
  const items = await readModelMenu(page);
  const names = items.map((m) => m.name);
  let index = items.findIndex((m) => sameModel(m.name, wanted));
  let replaced: string | undefined;
  if (index < 0 && allowReplacement) {
    const next = pickReplacement(wanted, names);
    if (next) {
      replaced = next;
      index = items.findIndex((m) => sameModel(m.name, next));
    }
  }
  if (index < 0) {
    await dismissOverlays(page);
    throw optionNotAvailable("model", wanted, names);
  }
  await clickRobust(selectors.modelMenuItems.locate(page).nth(index));
  await page.waitForTimeout(500);
  await openSettings(page);
  return replaced ? { replaced } : {};
}

export interface SliderState {
  value: number;
  min: number;
  max: number;
}

/**
 * Where to move the Length slider for `wantedSec`. Its value is not the length (Omni 1.2 Flash maps 0..12 to
 * 3..15 s), so the offset comes from the length the pill shows for the current value. Undefined when the slider
 * cannot reach that length.
 */
export function lengthSliderTarget(
  slider: SliderState,
  shownSec: number,
  wantedSec: number,
): number | undefined {
  const target = slider.value + wantedSec - shownSec;
  return target >= slider.min && target <= slider.max ? target : undefined;
}

/** The lengths the slider offers, e.g. "3s-15s". */
export function lengthSliderRange(slider: SliderState, shownSec: number): string {
  const offset = shownSec - slider.value;
  return `${slider.min + offset}s-${slider.max + offset}s`;
}

/**
 * Sets the clip length: duration chips where Flow shows them, else the Length slider (Omni 1.2 Flash). A model
 * with one length shows neither, so the request passes when the pill already shows that length.
 */
async function chooseDuration(page: Page, seconds: number): Promise<void> {
  const wanted = `${seconds}s`;
  const chips = durationChips(page);
  if ((await chips.filter({ visible: true }).count()) > 0) {
    await pick(page, "duration", wanted, exact(chips, wanted), chips);
    return;
  }
  const notOffered = async (offered: string[]) => {
    await dismissOverlays(page).catch(() => undefined);
    return optionNotAvailable("duration", wanted, offered);
  };
  const slider = selectors.lengthSlider.locate(page).first();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const shown = (await readSettingsTrigger(page)).durationSec;
    if (shown === seconds) return;
    if (shown === undefined || !(await usable(slider))) {
      throw await notOffered(shown === undefined ? [] : [`${shown}s`]);
    }
    const state = await slider.evaluate((el) => {
      const input = el as HTMLInputElement;
      return { value: Number(input.value), min: Number(input.min), max: Number(input.max) };
    });
    const target = lengthSliderTarget(state, shown, seconds);
    if (target === undefined) throw await notOffered([lengthSliderRange(state, shown)]);
    // Setting the value and sending input and change is what moves Flow's slider (verified live, December 2026).
    await slider.evaluate((el, value) => {
      const input = el as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }, String(target));
    await page.waitForTimeout(400);
  }
  const shown = (await readSettingsTrigger(page)).durationSec;
  if (shown !== seconds) throw await notOffered(shown === undefined ? [] : [`${shown}s`]);
}

/** Video ratios are chips in the popover; image ratios are items of the "Aspect ratio" menu. */
async function chooseRatio(page: Page, ratio: string): Promise<void> {
  const menu = selectors.aspectRatioButton.locate(page).first();
  if (!(await usable(ratioChip(page, ratio))) && (await usable(menu))) {
    if ((await readAspectRatio(page)) === ratio) return;
    await clickRobust(menu);
    const items = selectors.ratioMenuItems.locate(page);
    await items
      .first()
      .waitFor({ state: "visible", timeout: 3000 })
      .catch(() => undefined);
    const offered = async () =>
      (await items.allTextContents()).map((s) => /\d+:\d+/.exec(s)?.[0] ?? s.trim());
    await pick(page, "ratio", ratio, ratioMenuItem(page, ratio), offered);
    return;
  }
  const offered = async () => {
    const found: string[] = [];
    for (const r of Object.keys(RATIO_ICON)) if (await usable(ratioChip(page, r))) found.push(r);
    return found;
  };
  await pick(page, "ratio", ratio, ratioChip(page, ratio), offered);
}

/** Splits a model label into its name and its numeric version, when it ends in one: "Nano Banana 2.1" -> ["Nano Banana", 2.1]. */
function splitVersion(label: string): { name: string; version?: number } {
  const trimmed = label.trim();
  const cut = trimmed.lastIndexOf(" ");
  if (cut < 0) return { name: trimmed };
  const tail = trimmed.slice(cut + 1);
  // At most one dot: "2.1.1" is not a number, and a version that cannot be compared is not stepped up from.
  const version = /^\d+(\.\d+)?$/.test(tail) ? Number(tail) : undefined;
  return version === undefined
    ? { name: trimmed }
    : { name: trimmed.slice(0, cut).trim(), version };
}

/**
 * The offered model that takes over from one Flow no longer offers: same name, next version up. When Flow replaces
 * "Nano Banana 2" with "Nano Banana 2.1" the configured model keeps working instead of failing every job. Anything
 * that is not the same family in the next version is left alone: guessing a replacement is worse than saying no.
 */
export function pickReplacement(wanted: string, offered: string[]): string | undefined {
  const from = splitVersion(wanted);
  if (from.version === undefined) return undefined;
  let best: { label: string; version: number } | undefined;
  for (const label of offered) {
    if (sameModel(label, wanted)) continue;
    const to = splitVersion(label);
    if (to.version === undefined || to.version <= from.version) continue;
    if (!sameModel(to.name, from.name)) continue;
    if (!best || to.version < best.version) best = { label, version: to.version };
  }
  return best?.label;
}

/**
 * Applies the request to the settings popover and verifies it. Throws `settings_not_applied`
 * on any mismatch. Returns the credit cost shown by Flow and the selected model.
 */
export async function applySettings(
  page: Page,
  request: JobRequest,
  options: { allowModelReplacement?: boolean } = {},
): Promise<{ cost: number; model: string; modelReplaced?: { from: string; to: string } }> {
  if (request.ratio && !(request.ratio in RATIO_ICON)) {
    throw notApplied(
      t("flow.gen.settingsMismatch", {
        field: "ratio",
        wanted: request.ratio,
        actual: Object.keys(RATIO_ICON).join(", "),
      }),
    );
  }
  await openSettings(page);
  await pick(
    page,
    "mode",
    request.type,
    modeButton(page, request.type),
    selectors.modeButtons.locate(page),
  );
  // Frames on/off changes which resolutions/durations Flow offers: set it first.
  if (request.type === "video")
    await setFramesMode(page, Boolean(request.startFrame || request.endFrame));
  const { replaced } = request.model
    ? await chooseModel(page, request.model, options.allowModelReplacement === true)
    : {};
  const wantedModel = replaced ?? request.model;
  if (request.ratio) await chooseRatio(page, request.ratio);
  if (request.resolution) {
    const all = resolutionChips(page);
    const offered = async () => (await visibleTexts(all)).map(resolutionLabel);
    await pick(page, "resolution", request.resolution, exact(all, request.resolution), offered);
  }
  if (request.duration) await chooseDuration(page, request.duration);
  await pick(
    page,
    "outputs",
    `x${request.outputs}`,
    outputChip(page, request.outputs),
    selectors.outputChips.locate(page),
  );

  await openSettings(page);
  const trigger = await readSettingsTrigger(page);
  const menuRatio = await readAspectRatio(page);
  const model = await readModelName(page);
  const diffs = diffSettings(
    {
      mode: request.type,
      ...(wantedModel ? { model: wantedModel } : {}),
      ...(request.ratio ? { ratio: request.ratio } : {}),
      outputs: request.outputs,
      ...(request.resolution ? { resolution: request.resolution } : {}),
      ...(request.duration ? { durationSec: request.duration } : {}),
    },
    // The pill shows a ratio icon only for the ratios it has one for; the menu button names every ratio.
    { ...trigger, model, ...(menuRatio ? { ratio: menuRatio } : {}) },
  );
  if (diffs.length > 0) {
    await dismissOverlays(page);
    throw notApplied(diffs.join("; "));
  }

  const text = await selectors.creditLine
    .locate(page)
    .first()
    .textContent({ timeout: 3000 })
    .catch(() => null);
  const cost = parseCredits(text ?? "");
  await dismissOverlays(page);
  // Images may show no cost line; videos must, so a missing one is never read as free.
  if (cost === undefined && request.type === "video") {
    throw new FlowPilotError("credits_unreadable", "flow.gen.creditsUnreadable");
  }
  return {
    cost: cost ?? 0,
    model,
    ...(replaced ? { modelReplaced: { from: request.model ?? "", to: replaced } } : {}),
  };
}
