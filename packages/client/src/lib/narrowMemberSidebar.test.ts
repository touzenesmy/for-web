/**
 * Unit tests for the narrow-desktop member-list collapse decision.
 *
 * The predicate is pure, so these run in the default node environment: the
 * threshold either side of it, the owner's call-window widths, the phone range,
 * and the fail-open inputs.
 */
import { describe, expect, test } from "vitest";

import {
  NARROW_MEMBER_SIDEBAR_WIDTH,
  narrowMemberSidebar,
} from "./narrowMemberSidebar";

describe("the narrow member-list decision", () => {
  test("the fit-control width and the probe's wide measurement stay open", () => {
    expect(NARROW_MEMBER_SIDEBAR_WIDTH).toBe(1100);
    expect(narrowMemberSidebar(1100)).toBe(false);
    expect(narrowMemberSidebar(1180)).toBe(false);
  });

  test("one pixel under the threshold collapses", () => {
    expect(narrowMemberSidebar(1099)).toBe(true);
  });

  test("the owner's call-window widths collapse", () => {
    expect(narrowMemberSidebar(1000)).toBe(true);
    expect(narrowMemberSidebar(960)).toBe(true);
    expect(narrowMemberSidebar(900)).toBe(true);
  });

  test("widths below the threshold collapse", () => {
    expect(narrowMemberSidebar(800)).toBe(true);
    expect(narrowMemberSidebar(768)).toBe(true);
    expect(narrowMemberSidebar(700)).toBe(true);
    expect(narrowMemberSidebar(668)).toBe(true);
    expect(narrowMemberSidebar(640)).toBe(true);
  });

  test("the phone range collapses, though the drawer owns the layout there", () => {
    expect(narrowMemberSidebar(580)).toBe(true);
  });

  test("zero, negative, NaN and infinite widths fail open", () => {
    expect(narrowMemberSidebar(0)).toBe(false);
    expect(narrowMemberSidebar(-1)).toBe(false);
    expect(narrowMemberSidebar(NaN)).toBe(false);
    expect(narrowMemberSidebar(Infinity)).toBe(false);
  });
});
