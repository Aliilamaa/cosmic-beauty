import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Generic scroll-snap carousel: track ref, prev/next buttons, arrow-key
 * support, pause-on-hover/focus, prefers-reduced-motion handling. Used for
 * both the "Discover something new" product row (autoplay) and the "Shop by
 * category" row (autoplay={false}) -- the item markup is supplied by the
 * caller via `renderItem` so this file stays content-agnostic.
 */
export default function DiscoveryCarousel({
  items,
  renderItem,
  getKey = (item) => item.id ?? item.slug,
  heading,
  headingId,
  trackAriaLabel,
  trackClassName = "storefront-carousel-track",
  sectionClassName = "storefront-section storefront-discovery",
  prevLabel = "Previous items",
  nextLabel = "Next items",
  autoplay = true,
  autoplayInterval = 7000,
  loop = true,
}) {
  const trackRef = useRef(null);
  const [paused, setPaused] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [boundaries, setBoundaries] = useState({
    overflow: false,
    atStart: true,
    atEnd: true,
  });

  useEffect(() => {
    if (loop) return undefined;
    const track = trackRef.current;
    if (!track) return undefined;
    const update = () => {
      const maximum = Math.max(0, track.scrollWidth - track.clientWidth);
      const next = {
        overflow: maximum > 2,
        atStart: track.scrollLeft <= 2,
        atEnd: track.scrollLeft >= maximum - 2,
      };
      setBoundaries((current) =>
        current.overflow === next.overflow &&
        current.atStart === next.atStart &&
        current.atEnd === next.atEnd
          ? current
          : next
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(track);
    for (const item of track.children) observer.observe(item);
    track.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      observer.disconnect();
      track.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [loop, items]);

  const move = useCallback(
    (direction) => {
      const track = trackRef.current;
      if (!track) return;
      if (!loop) {
        const first = track.children[0];
        const second = track.children[1];
        if (!first) return;
        const width = first.getBoundingClientRect().width;
        const stride = second
          ? second.getBoundingClientRect().left - first.getBoundingClientRect().left
          : width;
        if (stride <= 0) return;
        const gap = stride - width;
        const visible = Math.max(
          1,
          Math.floor((track.clientWidth + gap + 1) / stride)
        );
        const maximum = Math.max(0, track.scrollWidth - track.clientWidth);
        const current = Math.round(track.scrollLeft / stride);
        const target = Math.max(
          0,
          Math.min(maximum, (current + direction * visible) * stride)
        );
        track.scrollTo({
          left: target,
          behavior: reducedMotion ? "instant" : "smooth",
        });
        return;
      }
      const distance = Math.max(track.clientWidth * 0.8, 260);
      const maximum = Math.max(0, track.scrollWidth - track.clientWidth);
      const target =
        direction > 0
          ? track.scrollLeft >= maximum - 2
            ? 0
            : Math.min(maximum, track.scrollLeft + distance)
          : track.scrollLeft <= 2
            ? maximum
            : Math.max(0, track.scrollLeft - distance);
      track.scrollBy({
        left: target - track.scrollLeft,
        behavior: reducedMotion ? "auto" : "smooth",
      });
    },
    [reducedMotion, loop]
  );

  useEffect(() => {
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!media) return undefined;
    const update = () => setReducedMotion(media.matches);
    update();
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, []);

  useEffect(() => {
    if (!autoplay || paused || reducedMotion || items.length < 2)
      return undefined;
    const interval = window.setInterval(() => move(1), autoplayInterval);
    return () => window.clearInterval(interval);
  }, [autoplay, autoplayInterval, move, paused, items.length, reducedMotion]);

  if (!items.length) return null;
  return (
    <section
      className={sectionClassName}
      aria-labelledby={headingId}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget))
          setPaused(false);
      }}
    >
      <div className="storefront-section-heading storefront-carousel-heading">
        <h2 id={headingId}>{heading}</h2>
        {loop || boundaries.overflow ? (
          <div className="storefront-carousel-actions">
            <button
              type="button"
              aria-label={prevLabel}
              disabled={!loop && boundaries.atStart}
              onClick={() => move(-1)}
            >
              ←
            </button>
            <button
              type="button"
              aria-label={nextLabel}
              disabled={!loop && boundaries.atEnd}
              onClick={() => move(1)}
            >
              →
            </button>
          </div>
        ) : null}
      </div>
      <div
        ref={trackRef}
        className={trackClassName}
        role="region"
        aria-label={trackAriaLabel}
        tabIndex="0"
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            move(event.key === "ArrowRight" ? 1 : -1);
          }
        }}
        onPointerDown={() => setPaused(true)}
        onPointerUp={() => setPaused(false)}
        onPointerCancel={() => setPaused(false)}
      >
        {items.map((item) => (
          <div className="storefront-carousel-item" key={getKey(item)}>
            {renderItem(item)}
          </div>
        ))}
      </div>
    </section>
  );
}
