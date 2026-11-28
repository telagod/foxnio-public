export const TOUCH_TAP_SLOP_PX = 10;

export interface TouchTapGuard {
  onTouchStart(x: number, y: number): void;
  onTouchMove(x: number, y: number): void;
  onTouchCancel(): void;
  consumeSuppressedClick(): boolean;
}

/**
 * Swallow synthesized trailing click events after touch panning exceeds 10px,
 * eliminating accidental file/link activation while scrolling on touch screens.
 */
export function createTouchTapGuard(slopPx = TOUCH_TAP_SLOP_PX): TouchTapGuard {
  let active = false;
  let startX = 0;
  let startY = 0;
  let suppressed = false;

  return {
    onTouchStart(x: number, y: number) {
      active = true;
      startX = x;
      startY = y;
      suppressed = false;
    },
    onTouchMove(x: number, y: number) {
      if (!active || suppressed) return;
      if (Math.hypot(x - startX, y - startY) > slopPx) {
        suppressed = true;
      }
    },
    onTouchCancel() {
      active = false;
    },
    consumeSuppressedClick(): boolean {
      const wasSuppressed = suppressed;
      suppressed = false;
      active = false;
      return wasSuppressed;
    },
  };
}
