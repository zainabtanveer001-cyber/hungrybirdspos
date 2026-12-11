import { describe, expect, it } from 'vitest';
import {
  clampScrollLeft,
  computeArrowScrollDelta,
  computeDragUpdate,
  computeOverflowState,
  computeWheelScrollDelta,
  DEFAULT_DRAG_THRESHOLD_PX,
  startLeftClickDrag,
} from '../src/lib/horizontalDragScroll';

describe('horizontalDragScroll pure logic', () => {
  it('starts drag strictly on primary left-click (button === 0) and ignores right/middle clicks', () => {
    expect(startLeftClickDrag(2, 180, 40)).toBeNull();
    expect(startLeftClickDrag(1, 180, 40)).toBeNull();
    expect(startLeftClickDrag(3, 180, 40)).toBeNull();
    expect(startLeftClickDrag(0, Number.NaN, 40)).toBeNull();

    expect(startLeftClickDrag(0, 180, -25)).toEqual({
      active: true,
      startX: 180,
      startScrollLeft: 0,
      dragged: false,
    });

    expect(startLeftClickDrag(0, 240, 120)).toEqual({
      active: true,
      startX: 240,
      startScrollLeft: 120,
      dragged: false,
    });
  });

  it('keeps scrollLeft locked within the 6px click threshold and pans smoothly past it', () => {
    expect(DEFAULT_DRAG_THRESHOLD_PX).toBe(6);
    const start = startLeftClickDrag(0, 200, 100)!;

    // Tiny pointer jitter during a normal category button click should not initiate a drag
    const jitter = computeDragUpdate(start, 206, 500);
    expect(jitter.moved).toBe(false);
    expect(jitter.nextState.dragged).toBe(false);
    expect(jitter.nextScrollLeft).toBe(100);

    // Dragging left by 80px slides the strip right (+80px)
    const panRight = computeDragUpdate(jitter.nextState, 120, 500);
    expect(panRight.moved).toBe(true);
    expect(panRight.nextState.dragged).toBe(true);
    expect(panRight.nextScrollLeft).toBe(180);

    // Even if cursor returns back near startX before mouseup, dragged remains true to suppress accidental click
    const backNearStart = computeDragUpdate(panRight.nextState, 199, 500);
    expect(backNearStart.moved).toBe(true);
    expect(backNearStart.nextState.dragged).toBe(true);
    expect(backNearStart.nextScrollLeft).toBe(101);

    // Clamps cleanly at [0, maxScrollLeft]
    expect(computeDragUpdate(panRight.nextState, 500, 500).nextScrollLeft).toBe(0);
    expect(computeDragUpdate(panRight.nextState, -600, 500).nextScrollLeft).toBe(500);
    expect(computeDragUpdate(panRight.nextState, 50, -10).nextScrollLeft).toBe(0);
  });

  it('computes left and right overflow visibility with HiDPI epsilon tolerance', () => {
    expect(computeOverflowState(0, 400, 400)).toEqual({
      canScrollLeft: false,
      canScrollRight: false,
    });
    expect(computeOverflowState(0, 402, 400)).toEqual({
      canScrollLeft: false,
      canScrollRight: false,
    });
    expect(computeOverflowState(0, 400, 0)).toEqual({
      canScrollLeft: false,
      canScrollRight: false,
    });

    expect(computeOverflowState(0, 800, 400)).toEqual({
      canScrollLeft: false,
      canScrollRight: true,
    });
    expect(computeOverflowState(150, 800, 400)).toEqual({
      canScrollLeft: true,
      canScrollRight: true,
    });
    expect(computeOverflowState(399, 800, 400)).toEqual({
      canScrollLeft: true,
      canScrollRight: false,
    });
  });

  it('translates vertical wheel and horizontal deltaX only when the strip overflows', () => {
    expect(computeWheelScrollDelta(0, 120, 0, 400, 400)).toBe(0);
    expect(computeWheelScrollDelta(0, 0, 0, 400, 900)).toBe(0);

    // Vertical mouse wheel turns into horizontal scroll pixels
    expect(computeWheelScrollDelta(0, 100, 0, 400, 900)).toBe(100);
    // Horizontal trackpad swipe wins when larger than vertical drift
    expect(computeWheelScrollDelta(-64, 12, 0, 400, 900)).toBe(-64);
    // Line mode (1) and Page mode (2) scale cleanly
    expect(computeWheelScrollDelta(0, 3, 1, 400, 900)).toBe(96);
    expect(computeWheelScrollDelta(0, -1, 2, 400, 900)).toBe(-400);
  });

  it('calculates proportional arrow button scroll steps with a 160px floor', () => {
    expect(clampScrollLeft(Number.POSITIVE_INFINITY, 250)).toBe(0);
    expect(computeArrowScrollDelta('left', 180)).toBe(-160);
    expect(computeArrowScrollDelta('right', 180)).toBe(160);
    expect(computeArrowScrollDelta('left', 600)).toBe(-390);
    expect(computeArrowScrollDelta('right', 600)).toBe(390);
  });
});
