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
}) {
  const trackRef = useRef(null);
  const [paused, setPaused] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);

  const move = useCallback(
    (direction) => {
      const track = trackRef.current;
      if (!track) return;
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
    [reducedMotion]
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
        <div className="storefront-carousel-actions">
          <button type="button" aria-label={prevLabel} onClick={() => move(-1)}>
            ←
          </button>
          <button type="button" aria-label={nextLabel} onClick={() => move(1)}>
            →
          </button>
        </div>
      </div>
      <div
        ref={trackRef}
        className={trackClassName}
        role="region"
        aria-label={trackAriaLabel}
        tabIndex="0"
        onKeyDown={(event) => {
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
