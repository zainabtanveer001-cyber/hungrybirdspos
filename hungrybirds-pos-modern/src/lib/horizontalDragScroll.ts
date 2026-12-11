export const DEFAULT_DRAG_THRESHOLD_PX = 6;
export const OVERFLOW_EPSILON_PX = 2;

export interface DragScrollState {
  active: boolean;
  startX: number;
  startScrollLeft: number;
  dragged: boolean;
}

export interface OverflowState {
  canScrollLeft: boolean;
  canScrollRight: boolean;
}

/**
 * Clamp a horizontal scroll offset within [0, maxScrollLeft], handling
 * non-finite values safely.
 */
export function clampScrollLeft(scrollLeft: number, maxScrollLeft: number): number {
  const safeMax = Number.isFinite(maxScrollLeft) ? Math.max(0, maxScrollLeft) : 0;
  if (!Number.isFinite(scrollLeft) || scrollLeft <= 0) return 0;
  return Math.min(scrollLeft, safeMax);
}

/**
 * Begin a horizontal drag session strictly on primary left-click (button === 0).
 * Right-click (2), middle-click (1), and other auxiliary buttons return null so
 * native context menus and secondary actions stay untouched.
 */
export function startLeftClickDrag(
  button: number,
  clientX: number,
  scrollLeft: number,
): DragScrollState | null {
  if (button !== 0 || !Number.isFinite(clientX)) return null;
  return {
    active: true,
    startX: clientX,
    startScrollLeft: clampScrollLeft(scrollLeft, Number.MAX_SAFE_INTEGER),
    dragged: false,
  };
}

/**
 * Compute the updated drag state and target scrollLeft after mouse movement.
 * Keeps scrollLeft anchored until pointer movement exceeds thresholdPx so
 * ordinary category clicks never jitter.
 */
export function computeDragUpdate(
  state: DragScrollState,
  clientX: number,
  maxScrollLeft: number,
  thresholdPx: number = DEFAULT_DRAG_THRESHOLD_PX,
): { nextState: DragScrollState; nextScrollLeft: number; moved: boolean } {
  if (!state.active || !Number.isFinite(clientX)) {
    return { nextState: state, nextScrollLeft: state.startScrollLeft, moved: false };
  }

  const deltaX = clientX - state.startX;
  const safeThreshold = Number.isFinite(thresholdPx) ? Math.max(0, thresholdPx) : DEFAULT_DRAG_THRESHOLD_PX;
  const dragged = state.dragged || Math.abs(deltaX) > safeThreshold;

  if (!dragged) {
    return {
      nextState: state,
      nextScrollLeft: state.startScrollLeft,
      moved: false,
    };
  }

  const nextState = state.dragged ? state : { ...state, dragged: true };
  return {
    nextState,
    nextScrollLeft: clampScrollLeft(state.startScrollLeft - deltaX, maxScrollLeft),
    moved: true,
  };
}

/**
 * Determine whether a horizontal container can scroll left or right using a small
 * epsilon for HiDPI/fractional zoom rounding on Windows displays.
 */
export function computeOverflowState(
  scrollLeft: number,
  scrollWidth: number,
  clientWidth: number,
): OverflowState {
  if (
    !Number.isFinite(scrollWidth) ||
    !Number.isFinite(clientWidth) ||
    clientWidth <= 0 ||
    scrollWidth <= clientWidth + OVERFLOW_EPSILON_PX
  ) {
    return { canScrollLeft: false, canScrollRight: false };
  }

  const maxScrollLeft = scrollWidth - clientWidth;
  const clamped = clampScrollLeft(scrollLeft, maxScrollLeft);
  return {
    canScrollLeft: clamped > OVERFLOW_EPSILON_PX,
    canScrollRight: clamped < maxScrollLeft - OVERFLOW_EPSILON_PX,
  };
}

/**
 * Convert mouse-wheel delta into horizontal pixels when a category bar overflows.
 * Supports vertical wheel-to-horizontal translation as well as trackpad deltaX.
 */
export function computeWheelScrollDelta(
  deltaX: number,
  deltaY: number,
  deltaMode: number,
  clientWidth: number,
  scrollWidth: number,
): number {
  if (
    !Number.isFinite(clientWidth) ||
    !Number.isFinite(scrollWidth) ||
    clientWidth <= 0 ||
    scrollWidth <= clientWidth + OVERFLOW_EPSILON_PX
  ) {
    return 0;
  }

  const absX = Number.isFinite(deltaX) ? Math.abs(deltaX) : 0;
  const absY = Number.isFinite(deltaY) ? Math.abs(deltaY) : 0;
  const raw = absY > absX ? deltaY : deltaX;
  if (!Number.isFinite(raw) || raw === 0) return 0;

  // Normalize DOM_DELTA_LINE (1) and DOM_DELTA_PAGE (2) to pixel distances.
  const multiplier =
    deltaMode === 1 ? 32 : deltaMode === 2 ? Math.max(120, clientWidth || 240) : 1;
  return raw * multiplier;
}

/**
 * Compute scroll step distance when pressing the left or right overflow arrows.
 */
export function computeArrowScrollDelta(
  direction: 'left' | 'right',
  clientWidth: number,
): number {
  const safeWidth = Number.isFinite(clientWidth) && clientWidth > 0 ? clientWidth : 260;
  const step = Math.max(160, Math.round(safeWidth * 0.65));
  return direction === 'left' ? -step : step;
}
