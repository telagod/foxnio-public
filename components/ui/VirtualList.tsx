"use client";

import React, { useEffect, useRef, useState, type CSSProperties } from "react";

export interface VirtualListProps<T> {
  items: readonly T[];
  rowHeight: number;
  defaultViewportHeight?: number;
  virtualizeThreshold?: number;
  overscan?: number;
  className?: string;
  style?: CSSProperties;
  id?: string;
  role?: string;
  ariaLabel?: string;
  getItemKey: (item: T, index: number) => string;
  renderItem: (item: T, index: number) => React.ReactNode;
}

/**
 * Fixed-row-height virtualized scroll container. Falls back to normal flow when
 * the list stays at or below `virtualizeThreshold` so SSR and small lists pay zero overhead.
 */
export function VirtualList<T>({
  items,
  rowHeight,
  defaultViewportHeight = 400,
  virtualizeThreshold = 36,
  overscan = 6,
  className,
  style,
  id,
  role,
  ariaLabel,
  getItemKey,
  renderItem,
}: VirtualListProps<T>) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(defaultViewportHeight);
  const shouldVirtualize = items.length > virtualizeThreshold;

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const nextHeight = el.clientHeight;
      if (nextHeight > 0) setViewportHeight(nextHeight);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [shouldVirtualize]);

  const totalHeight = items.length * rowHeight;
  const maxScroll = Math.max(0, totalHeight - viewportHeight);
  const effectiveScrollTop = Math.min(scrollTop, maxScroll);

  const handleScroll = (event: React.UIEvent<HTMLDivElement>) => {
    if (!shouldVirtualize) return;
    setScrollTop(event.currentTarget.scrollTop);
  };

  if (!shouldVirtualize) {
    return (
      <div
        ref={containerRef}
        id={id}
        role={role}
        aria-label={ariaLabel}
        className={className}
        style={style}
      >
        {items.map((item, index) => (
          <React.Fragment key={getItemKey(item, index)}>
            {renderItem(item, index)}
          </React.Fragment>
        ))}
      </div>
    );
  }

  const startIndex = Math.max(0, Math.floor(effectiveScrollTop / rowHeight) - overscan);
  const visibleCount = Math.max(1, Math.ceil(viewportHeight / rowHeight) + overscan * 2);
  const endIndex = Math.min(items.length, startIndex + visibleCount);
  const offsetY = startIndex * rowHeight;
  const slice = items.slice(startIndex, endIndex);

  return (
    <div
      ref={containerRef}
      id={id}
      role={role}
      aria-label={ariaLabel}
      className={className}
      style={{ overflowY: "auto", ...style }}
      onScroll={handleScroll}
    >
      <div style={{ height: totalHeight, position: "relative" }}>
        <div
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            transform: `translateY(${offsetY}px)`,
          }}
        >
          {slice.map((item, sliceIndex) => {
            const index = startIndex + sliceIndex;
            return (
              <div
                key={getItemKey(item, index)}
                style={{ height: rowHeight, display: "flex", alignItems: "stretch" }}
              >
                {renderItem(item, index)}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
