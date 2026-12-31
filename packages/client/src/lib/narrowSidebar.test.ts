/**
 * Unit tests for the narrow-desktop sidebar collapse decision.
 *
 * The predicate is pure, so these run in the default node environment: the width
 * the probe measured as the fit control, the threshold either side of it, the
 * widths below it, and the fail-open inputs.
 */
import { describe, expect, test } from "vitest";

import {
  NARROW_SIDEBAR_QUERY,
  NARROW_SIDEBAR_WIDTH,
  narrowSidebar,
} from "./narrowSidebar";

describe("the narrow sidebar decision", () => {
  test("the width the probe measured as the fit control stays open", () => {
    expect(NARROW_SIDEBAR_WIDTH).toBe(1180);
    expect(narrowSidebar(1180)).toBe(false);
  });

  test("one pixel under the threshold collapses", () => {
    expect(narrowSidebar(1179)).toBe(true);
  });

  test("the owner's split-screen width collapses", () => {
    expect(narrowSidebar(1172)).toBe(true);
  });

  test("widths below the threshold collapse", () => {
    expect(narrowSidebar(960)).toBe(true);
    expect(narrowSidebar(840)).toBe(true);
    expect(narrowSidebar(700)).toBe(true);
  });

  test("the phone range collapses, though the drawer owns the layout there", () => {
    expect(narrowSidebar(580)).toBe(true);
  });

  test("zero, negative, NaN and infinite widths fail open", () => {
    expect(narrowSidebar(0)).toBe(false);
    expect(narrowSidebar(-1)).toBe(false);
    expect(narrowSidebar(NaN)).toBe(false);
    expect(narrowSidebar(Infinity)).toBe(false);
  });

  test("the media query twin matches one pixel under the width", () => {
    expect(NARROW_SIDEBAR_QUERY).toBe("(max-width: 1179px)");
  });
});
