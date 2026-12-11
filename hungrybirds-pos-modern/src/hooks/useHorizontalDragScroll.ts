import { useCallback, useEffect, useRef, useState } from 'react';
import type { DragEvent as ReactDragEvent, MouseEvent as ReactMouseEvent } from 'react';
import {
  clampScrollLeft,
  computeArrowScrollDelta,
  computeDragUpdate,
  computeOverflowState,
  computeWheelScrollDelta,
  startLeftClickDrag,
} from '../lib/horizontalDragScroll';
import type { DragScrollState, OverflowState } from '../lib/horizontalDragScroll';

export function useHorizontalDragScroll(contentKey?: string | number) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<DragScrollState | null>(null);
  const suppressClickRef = useRef(false);
  const clearSuppressTimerRef = useRef<number | null>(null);
  const cleanupDragListenersRef = useRef<(() => void) | null>(null);

  const [isDragging, setIsDragging] = useState(false);
  const [overflow, setOverflow] = useState<OverflowState>({
    canScrollLeft: false,
    canScrollRight: false,
  });

  const clearSuppressTimer = useCallback(() => {
    if (clearSuppressTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(clearSuppressTimerRef.current);
      clearSuppressTimerRef.current = null;
    }
  }, []);

  const syncOverflow = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const next = computeOverflowState(el.scrollLeft, el.scrollWidth, el.clientWidth);
    setOverflow((prev) =>
      prev.canScrollLeft === next.canScrollLeft && prev.canScrollRight === next.canScrollRight
        ? prev
        : next,
    );
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const el = scrollRef.current;
    if (!el) return;

    const rafId = window.requestAnimationFrame(syncOverflow);
    const onScroll = () => syncOverflow();
    const onResize = () => syncOverflow();
    const onWheel = (e: WheelEvent) => {
      const delta = computeWheelScrollDelta(
        e.deltaX,
        e.deltaY,
        e.deltaMode,
        el.clientWidth,
        el.scrollWidth,
      );
      if (delta === 0) return;
      e.preventDefault();
      el.scrollLeft = clampScrollLeft(el.scrollLeft + delta, el.scrollWidth - el.clientWidth);
      syncOverflow();
    };

    el.addEventListener('scroll', onScroll, { passive: true });
    el.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('resize', onResize, { passive: true });

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => syncOverflow());
      resizeObserver.observe(el);
    }

    return () => {
      window.cancelAnimationFrame(rafId);
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('wheel', onWheel);
      window.removeEventListener('resize', onResize);
      resizeObserver?.disconnect();
    };
  }, [syncOverflow]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (contentKey === undefined) return;
    const rafId = window.requestAnimationFrame(syncOverflow);
    return () => window.cancelAnimationFrame(rafId);
  }, [syncOverflow, contentKey]);

  useEffect(() => {
    return () => {
      cleanupDragListenersRef.current?.();
      cleanupDragListenersRef.current = null;
      clearSuppressTimer();
    };
  }, [clearSuppressTimer]);

  const endDrag = useCallback(() => {
    cleanupDragListenersRef.current?.();
    cleanupDragListenersRef.current = null;

    const wasDragged = Boolean(dragStateRef.current?.dragged);
    dragStateRef.current = null;
    setIsDragging(false);

    if (wasDragged && typeof window !== 'undefined') {
      suppressClickRef.current = true;
      clearSuppressTimer();
      clearSuppressTimerRef.current = window.setTimeout(() => {
        suppressClickRef.current = false;
        clearSuppressTimerRef.current = null;
      }, 0);
    }
  }, [clearSuppressTimer]);

  const handleMouseDown = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      if (typeof window === 'undefined') return;
      const el = scrollRef.current;
      if (!el) return;

      const initial = startLeftClickDrag(e.button, e.clientX, el.scrollLeft);
      if (!initial) return;

      suppressClickRef.current = false;
      clearSuppressTimer();
      cleanupDragListenersRef.current?.();
      cleanupDragListenersRef.current = null;

      dragStateRef.current = initial;

      const onWindowMouseMove = (ev: MouseEvent) => {
        const active = dragStateRef.current;
        const container = scrollRef.current;
        if (!active || !container || (ev.buttons & 1) === 0) {
          endDrag();
          return;
        }
        const maxScrollLeft = container.scrollWidth - container.clientWidth;
        const { nextState, nextScrollLeft, moved } = computeDragUpdate(
          active,
          ev.clientX,
          maxScrollLeft,
        );
        dragStateRef.current = nextState;
        if (moved) {
          setIsDragging(true);
          container.scrollLeft = nextScrollLeft;
          syncOverflow();
        }
      };

      const onWindowMouseUp = () => endDrag();
      const onWindowBlur = () => endDrag();

      window.addEventListener('mousemove', onWindowMouseMove);
      window.addEventListener('mouseup', onWindowMouseUp);
      window.addEventListener('blur', onWindowBlur);

      cleanupDragListenersRef.current = () => {
        window.removeEventListener('mousemove', onWindowMouseMove);
        window.removeEventListener('mouseup', onWindowMouseUp);
        window.removeEventListener('blur', onWindowBlur);
      };
    },
    [clearSuppressTimer, endDrag, syncOverflow],
  );

  const handleClickCapture = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      if (!suppressClickRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      suppressClickRef.current = false;
      clearSuppressTimer();
    },
    [clearSuppressTimer],
  );

  const handleDragStart = useCallback((e: ReactDragEvent<HTMLDivElement>) => {
    e.preventDefault();
  }, []);

  const scrollByArrow = useCallback(
    (direction: 'left' | 'right') => {
      const el = scrollRef.current;
      if (!el) return;
      const delta = computeArrowScrollDelta(direction, el.clientWidth);
      if (typeof el.scrollBy === 'function') {
        el.scrollBy({ left: delta, behavior: 'smooth' });
      } else {
        el.scrollLeft = clampScrollLeft(el.scrollLeft + delta, el.scrollWidth - el.clientWidth);
        syncOverflow();
      }
    },
    [syncOverflow],
  );

  return {
    scrollRef,
    isDragging,
    canScrollLeft: overflow.canScrollLeft,
    canScrollRight: overflow.canScrollRight,
    scrollByArrow,
    trackProps: {
      onMouseDown: handleMouseDown,
      onClickCapture: handleClickCapture,
      onDragStart: handleDragStart,
    },
  };
}
