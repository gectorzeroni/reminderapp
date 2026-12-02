import { describe, expect, it } from "vitest";
import { roundedRectPath } from "@/lib/rounded-rect-path";

describe("button outline geometry", () => {
  it("keeps squircle corners on a fourth-power superellipse at desktop and mobile widths", () => {
    for (const width of [268, 338, 476]) {
      const path = roundedRectPath(width, 72, 20, true);
      expect(path.startsWith(`M 21 1 H ${width - 21}`)).toBe(true);
      expect(path.endsWith("Z")).toBe(true);
      const points = [...path.matchAll(/L ([\d.-]+) ([\d.-]+)/g)].slice(0, 32);
      expect(points).toHaveLength(32);
      for (const [, x, y] of points) {
        const dx = (Number(x) - (width - 21)) / 20;
        const dy = (Number(y) - 21) / 20;
        expect(dx ** 4 + dy ** 4).toBeCloseTo(1, 3);
      }
    }
  });

  it("retains circular corners when native smoothing is unavailable", () => {
    expect(roundedRectPath(476, 72, 20, false)).toContain("A 20 20 0 0 1 475 21");
  });

  it("clamps oversized radii so the outline cannot cross itself", () => {
    for (const squircle of [false, true]) {
      const path = roundedRectPath(50, 22, 100, squircle);
      expect(path.startsWith("M 11 1 H 39")).toBe(true);
      expect(path).not.toMatch(/NaN|Infinity/);
    }
  });
});
