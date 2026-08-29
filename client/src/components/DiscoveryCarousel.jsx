import { useCallback, useEffect, useRef, useState } from "react";
import StorefrontProductCard from "./StorefrontProductCard.jsx";

export default function DiscoveryCarousel({ products }) {
  const trackRef = useRef(null);
  const [paused, setPaused] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);

  const move = useCallback(
    (direction) => {
      const track = trackRef.current;
      if (!track) return;
      track.scrollBy({
        left: direction * Math.max(track.clientWidth * 0.8, 260),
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
    if (paused || reducedMotion || products.length < 2) return undefined;
    const interval = window.setInterval(() => move(1), 7000);
    return () => window.clearInterval(interval);
  }, [move, paused, products.length, reducedMotion]);

  if (!products.length) return null;
  return (
    <section
      className="storefront-section storefront-discovery"
      aria-labelledby="discovery-heading"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget))
          setPaused(false);
      }}
    >
      <div className="storefront-section-heading storefront-carousel-heading">
        <h2 id="discovery-heading">DISCOVER SOMETHING NEW</h2>
        <div className="storefront-carousel-actions">
          <button
            type="button"
            aria-label="Previous products"
            onClick={() => move(-1)}
          >
            ←
          </button>
          <button
            type="button"
            aria-label="Next products"
            onClick={() => move(1)}
          >
            →
          </button>
        </div>
      </div>
      <div
        ref={trackRef}
        className="storefront-carousel-track"
        role="region"
        aria-label="Discover products carousel"
      >
        {products.map((product) => (
          <StorefrontProductCard key={product.slug} product={product} />
        ))}
      </div>
    </section>
  );
}
