import type { ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useHorizontalDragScroll } from '../hooks/useHorizontalDragScroll';

interface HorizontalDragScrollProps {
  ariaLabel: string;
  children: ReactNode;
  trackClassName?: string;
  size?: 'md' | 'sm';
  contentKey?: string | number;
  leftAriaLabel?: string;
  rightAriaLabel?: string;
}

export function HorizontalDragScroll({
  ariaLabel,
  children,
  trackClassName = 'flex gap-2 pb-1',
  size = 'md',
  contentKey,
  leftAriaLabel = 'Scroll categories left',
  rightAriaLabel = 'Scroll categories right',
}: HorizontalDragScrollProps) {
  const { scrollRef, isDragging, canScrollLeft, canScrollRight, scrollByArrow, trackProps } =
    useHorizontalDragScroll(contentKey);

  const arrowBtnSize = size === 'sm' ? 'w-7 h-7' : 'w-8 h-8';
  const arrowIconSize = size === 'sm' ? 'w-3.5 h-3.5' : 'w-4 h-4';
  const hasOverflow = canScrollLeft || canScrollRight;

  return (
    <div className="relative">
      {canScrollLeft && (
        <div className="pointer-events-none absolute inset-y-0 left-0 z-10 flex items-center pr-3 pb-1 bg-gradient-to-r from-white via-white/95 to-transparent">
          <button
            type="button"
            onClick={() => scrollByArrow('left')}
            aria-label={leftAriaLabel}
            className={`pointer-events-auto ${arrowBtnSize} rounded-full border border-[#788991] bg-white text-[#273238] shadow-sm hover:bg-[#eff6ff] hover:text-[#2941e0] hover:border-[#2941e0] transition flex items-center justify-center`}
          >
            <ChevronLeft className={arrowIconSize} aria-hidden />
          </button>
        </div>
      )}

      <div
        ref={scrollRef}
        role="group"
        aria-label={ariaLabel}
        data-drag-scroll="left-click"
        {...trackProps}
        className={`${trackClassName} overflow-x-auto scrollbar-none select-none touch-pan-x ${
          isDragging
            ? 'cursor-grabbing [&_button]:cursor-grabbing'
            : hasOverflow
              ? 'cursor-grab'
              : ''
        }`}
      >
        {children}
      </div>

      {canScrollRight && (
        <div className="pointer-events-none absolute inset-y-0 right-0 z-10 flex items-center pl-3 pb-1 bg-gradient-to-l from-white via-white/95 to-transparent">
          <button
            type="button"
            onClick={() => scrollByArrow('right')}
            aria-label={rightAriaLabel}
            className={`pointer-events-auto ${arrowBtnSize} rounded-full border border-[#788991] bg-white text-[#273238] shadow-sm hover:bg-[#eff6ff] hover:text-[#2941e0] hover:border-[#2941e0] transition flex items-center justify-center`}
          >
            <ChevronRight className={arrowIconSize} aria-hidden />
          </button>
        </div>
      )}
    </div>
  );
}
