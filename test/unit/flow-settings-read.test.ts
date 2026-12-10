import { describe, expect, it } from "vitest";
import { projectIdFromHref } from "../../src/flow/navigation.js";
import {
  CREDITS_RE,
  RATIO_ICON,
  RESOLUTION_CHIP_RE,
  chipLabelRe,
  ratioFromLabel,
  ratioItemRe,
  resolutionLabel,
} from "../../src/flow/selectors.js";
import {
  parseCredits,
  parseModelItem,
  parseSettingsTrigger,
} from "../../src/flow/settings-read.js";

describe("parseSettingsTrigger", () => {
  it("reads a video trigger", () => {
    expect(parseSettingsTrigger("Video · 720p · 8s crop_16_9 x1")).toEqual({
      mode: "video",
      resolution: "720p",
      durationSec: 8,
      ratio: "16:9",
      outputs: 1,
    });
  });

  it("reads the image trigger of a whole-number model version", () => {
    expect(parseSettingsTrigger("🍌 Nano Banana 3 crop_9_16 x2")).toEqual({
      mode: "image",
      model: "Nano Banana 3",
      ratio: "9:16",
      outputs: 2,
    });
  });

  it("reads an image trigger with its model", () => {
    expect(parseSettingsTrigger("🍌 Nano Banana 2 crop_16_9 x2")).toEqual({
      mode: "image",
      model: "Nano Banana 2",
      ratio: "16:9",
      outputs: 2,
    });
  });

  it("reads a 9:16 video with four outputs", () => {
    expect(parseSettingsTrigger("Video · 360p · 4s crop_9_16 x4")).toEqual({
      mode: "video",
      resolution: "360p",
      durationSec: 4,
      ratio: "9:16",
      outputs: 4,
    });
  });
});

describe("parseCredits", () => {
  it("reads the credit count", () => {
    expect(parseCredits("Generating will use 20 credits")).toBe(20);
    expect(parseCredits("Generating will use 0 credits")).toBe(0);
    expect(parseCredits("use 1 credit")).toBe(1);
  });

  it("returns undefined when the line is missing", () => {
    expect(parseCredits("Nothing here")).toBeUndefined();
    expect(CREDITS_RE.test("")).toBe(false);
  });
});

describe("parseModelItem", () => {
  it("detects the audio icon", () => {
    expect(parseModelItem("volume_up Veo 3.1 - Fast")).toEqual({
      name: "Veo 3.1 - Fast",
      audio: true,
    });
  });

  it("strips icon text glued to the name", () => {
    expect(parseModelItem("volume_upVeo 3.1 - Lite")).toEqual({
      name: "Veo 3.1 - Lite",
      audio: true,
    });
    expect(parseModelItem("volume_offOmni 1.1 Flash")).toEqual({
      name: "Omni 1.1 Flash",
      audio: false,
    });
  });

  it("strips the emoji of image models", () => {
    expect(parseModelItem("🍌 Nano Banana 2 arrow_drop_down")).toEqual({
      name: "Nano Banana 2",
      audio: false,
    });
  });

  // Flow's model menu (December 2026) renders a note after the name of a model it is retiring.
  it("leaves the menu item's note out of the name", () => {
    expect(parseModelItem("🍌 Nano Banana Pro Leaving Dec 22 ", " Leaving Dec 22 ")).toEqual({
      name: "Nano Banana Pro",
      audio: false,
    });
    expect(parseModelItem("🍌 Nano Banana 3", "")).toEqual({ name: "Nano Banana 3", audio: false });
  });
});

describe("image aspect ratio menu", () => {
  it("reads the ratio from the menu button's label", () => {
    expect(ratioFromLabel("Aspect ratio: 9:16")).toBe("9:16");
    expect(ratioFromLabel("Aspect ratio: 21:9")).toBe("21:9");
    expect(ratioFromLabel("Settings trigger")).toBeUndefined();
    expect(ratioFromLabel(null)).toBeUndefined();
  });

  it("matches the menu item of exactly that ratio", () => {
    expect(ratioItemRe("16:9").test(" 16:9 Widescreen ")).toBe(true);
    expect(ratioItemRe("1:1").test("1:1 Profile")).toBe(true);
    expect(ratioItemRe("1:1").test("1:16")).toBe(false);
    expect(ratioItemRe("16:9").test("21:9 Cinematic")).toBe(false);
    expect(ratioItemRe("9:16").test("9:16 Stories")).toBe(true);
  });
});

describe("ratio icons", () => {
  it("maps every ratio to a distinct icon", () => {
    expect(RATIO_ICON["4:3"]).toBe("crop_landscape");
    expect(RATIO_ICON["3:4"]).toBe("crop_portrait");
    expect(new Set(Object.values(RATIO_ICON)).size).toBe(Object.keys(RATIO_ICON).length);
  });
});

describe("projectIdFromHref", () => {
  const base = "https://flow.google.com/?hl=en";
  const id = "0b6f2c1e-1111-4222-8333-444455556666";

  it("resolves root-relative hrefs", () => {
    expect(projectIdFromHref(`/project/${id}`, base)).toBe(id);
  });

  it("ignores the viewer suffix and unrelated links", () => {
    expect(projectIdFromHref(`/project/${id}/edit/abc`, base)).toBe(id);
    expect(projectIdFromHref("/about", base)).toBeUndefined();
  });
});

describe("resolution chips", () => {
  // Flow renders 360p with an info icon whose ligature is part of the chip text: "360pinfo".
  it("matches a resolution chip that has an icon after its label", () => {
    expect(RESOLUTION_CHIP_RE.test("720p")).toBe(true);
    expect(RESOLUTION_CHIP_RE.test("360pinfo")).toBe(true);
    expect(RESOLUTION_CHIP_RE.test("8s")).toBe(false);
    expect(resolutionLabel("360pinfo")).toBe("360p");
    expect(resolutionLabel("720p")).toBe("720p");
  });

  it("finds a chip by its label, whatever icon text follows it", () => {
    expect(chipLabelRe("360p").test("360pinfo")).toBe(true);
    expect(chipLabelRe("720p").test("720p")).toBe(true);
    expect(chipLabelRe("10s").test("10s")).toBe(true);
    expect(chipLabelRe("1s").test("10s")).toBe(false);
    expect(chipLabelRe("360p").test("3600p")).toBe(false);
  });
});
