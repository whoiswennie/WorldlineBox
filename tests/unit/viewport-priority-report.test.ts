// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";

import { publishCanvasAssetLayoutIndex } from "../../src/renderer/canvas-asset-layout";
import {
  collectIntersectingCanvasAssetIds,
  composeBrowseViewportPriorityBands,
  orderedIdsForViewportPriorityReport,
} from "../../src/renderer/viewport-priority-report";

function fakeSlot(input: {
  assetId?: string;
  layoutId?: string;
  top: number;
  bottom: number;
}): HTMLElement {
  const slot = document.createElement("div");
  if (input.assetId !== undefined) {
    slot.className = "asset-card";
    slot.dataset.assetId = input.assetId;
  }
  if (input.layoutId !== undefined) slot.dataset.layoutAssetId = input.layoutId;
  slot.getBoundingClientRect = () => new DOMRect(0, input.top, 10, input.bottom - input.top);
  return slot;
}

describe("collectIntersectingCanvasAssetIds", () => {
  it("keeps intersecting cards in encounter order and skips overscan and placeholders", () => {
    const canvas = document.createElement("div");
    canvas.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
    canvas.append(
      fakeSlot({ assetId: "visible-1", top: 10, bottom: 40 }),
      fakeSlot({ layoutId: "visible-2", top: 40, bottom: 80 }),
      fakeSlot({ assetId: "below-fold", top: 120, bottom: 160 }),
      fakeSlot({ assetId: "__geometry__:3", top: 20, bottom: 50 }),
      fakeSlot({ assetId: "visible-1", top: 10, bottom: 40 }),
    );
    expect(collectIntersectingCanvasAssetIds(canvas, (assetId) => assetId.startsWith("__geometry__:"))).toEqual([
      "visible-1",
      "visible-2",
    ]);
  });

  it.each(["masonry-columns", "justified-rows"])("uses %s geometry for nested cards and measures edge slots", (layout) => {
    const canvas = document.createElement("div");
    canvas.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
    const grid = document.createElement("div");
    grid.className = layout;
    grid.getBoundingClientRect = vi.fn(() => new DOMRect(0, -10, 100, 300));
    canvas.append(grid);
    const below = fakeSlot({ layoutId: "below", top: 140, bottom: 160 });
    below.dataset.layoutIndex = "0";
    const card = fakeSlot({ assetId: "below", top: 140, bottom: 160 });
    below.append(card);
    const edge = fakeSlot({ layoutId: "edge", top: 99, bottom: 119 });
    edge.dataset.layoutIndex = "1";
    grid.append(below, edge);
    const measureBelow = vi.spyOn(below, "getBoundingClientRect");
    const measureCard = vi.spyOn(card, "getBoundingClientRect");
    const measureEdge = vi.spyOn(edge, "getBoundingClientRect");
    publishCanvasAssetLayoutIndex(grid, {
      total: 2,
      assetRectAtIndex: (index) => index === 0
        ? { id: "below", x: 0, y: 150, width: 10, height: 20 }
        : { id: "edge", x: 0, y: 110, width: 10, height: 20 },
      forEachIntersecting: () => {},
      forEachAll: () => {},
    });
    expect(collectIntersectingCanvasAssetIds(canvas, () => false)).toEqual(["edge"]);
    expect(grid.getBoundingClientRect).toHaveBeenCalledTimes(1);
    expect(measureBelow).not.toHaveBeenCalled();
    expect(measureCard).not.toHaveBeenCalled();
    expect(measureEdge).toHaveBeenCalledTimes(1);
  });
});

describe("orderedIdsForViewportPriorityReport", () => {
  it("walks the virtual layout around the visible window", () => {
    const ordered = ["a", "b", "c", "d", "e"];
    expect(orderedIdsForViewportPriorityReport({
      visibleIds: ["c"],
      virtualLayout: {
        indexOf: (assetId) => ordered.indexOf(assetId),
        idAt: (index) => ordered[index],
        total: ordered.length,
      },
      fallbackOrderedIds: ["fallback"],
    })).toEqual(["a", "b", "c", "d", "e"]);
  });
});

describe("composeBrowseViewportPriorityBands", () => {
  it("builds visible and neighbor bands from intersecting cards and scroll direction", () => {
    const bands = composeBrowseViewportPriorityBands({
      intersectingIds: ["c", "d"],
      focusedIds: ["viewer-1", undefined],
      orderedIds: ["a", "b", "c", "d", "e", "f"],
      loadedIds: ["c", "e"],
      scrollTop: 220,
      previousScrollTop: 200,
      viewportHeight: 100,
    });
    expect(bands?.visible).toEqual(["c", "d"]);
    expect(bands?.focused).toEqual(["viewer-1"]);
    expect(bands?.direction).toBe("down");
    expect(bands?.nearForward[0]).toBe("e");
  });
});
