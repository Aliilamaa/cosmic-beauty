import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { storefrontImageUrl } from "../services/storefrontApi.js";

const AUTO_ADVANCE_MS = 7000;
const SWIPE_THRESHOLD_PX = 45;

export default function HeroCarousel({ slides = [] }) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const pointerStart = useRef(null);
  const slideCount = slides.length;
  const visibleIndex = Math.min(activeIndex, Math.max(slideCount - 1, 0));

  const move = useCallback(
    (direction) => {
      if (slideCount < 2) return;
      setActiveIndex((index) => (index + direction + slideCount) % slideCount);
    },
    [slideCount]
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
    if (paused || reducedMotion || slideCount < 2) return undefined;
    const interval = window.setInterval(() => move(1), AUTO_ADVANCE_MS);
    return () => window.clearInterval(interval);
  }, [move, paused, reducedMotion, slideCount]);

  function handlePointerDown(event) {
    pointerStart.current = { id: event.pointerId, x: event.clientX };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setPaused(true);
  }

  function handlePointerUp(event) {
    const start = pointerStart.current;
    pointerStart.current = null;
    setPaused(false);
    if (!start || start.id !== event.pointerId) return;
    const distance = event.clientX - start.x;
    if (Math.abs(distance) >= SWIPE_THRESHOLD_PX) move(distance < 0 ? 1 : -1);
  }

  return (
    <section
      className="storefront-hero-carousel"
      aria-roledescription="carousel"
      aria-label="Cosmic Beauty highlights"
      tabIndex="0"
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          move(event.key === "ArrowRight" ? 1 : -1);
        }
      }}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget))
          setPaused(false);
      }}
    >
      <div
        className="storefront-hero-viewport"
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
        onPointerCancel={() => {
          pointerStart.current = null;
          setPaused(false);
        }}
      >
        {slideCount ? (
          <div
            className="storefront-hero-track"
            style={{ transform: `translateX(-${visibleIndex * 100}%)` }}
          >
            {slides.map((slide, index) => (
              <div
                key={`${slide.slug}-${slide.primaryImage.id}`}
                className="storefront-hero-slide"
                aria-hidden={index !== visibleIndex}
              >
                <img
                  src={storefrontImageUrl(
                    slide.primaryImage.id,
                    "main",
                    slide.primaryImage.version
                  )}
                  alt={slide.primaryImage.altText || slide.name}
                  width="1800"
                  height="760"
                  loading={index === 0 ? "eager" : "lazy"}
                  fetchPriority={index === 0 ? "high" : "auto"}
                  draggable="false"
                />
              </div>
            ))}
          </div>
        ) : (
          <div className="storefront-hero-placeholder" aria-hidden="true" />
        )}
      </div>

      <div className="storefront-hero-wordmark" aria-hidden="true">
        COSMIC BEAUTY
      </div>
      <div className="storefront-hero-content">
        <p className="storefront-kicker">
          AUTHENTIC BEAUTY, CURATED IN LEBANON
        </p>
        <h1>COSMIC BEAUTY</h1>
        <p>Makeup • Skincare • Haircare • Supplements • Body Care</p>
        <Link className="storefront-primary-action" to="/shop">
          SHOP NOW
        </Link>
      </div>

      {slideCount > 1 ? (
        <>
          <div className="storefront-hero-controls">
            <button
              type="button"
              aria-label="Previous hero slide"
              onClick={() => move(-1)}
            >
              ←
            </button>
            <button
              type="button"
              aria-label="Next hero slide"
              onClick={() => move(1)}
            >
              →
            </button>
          </div>
          <div
            className="storefront-hero-indicators"
            aria-label="Choose hero slide"
          >
            {slides.map((slide, index) => (
              <button
                key={slide.slug}
                type="button"
                aria-label={`Show hero slide ${index + 1}`}
                aria-current={index === visibleIndex ? "true" : undefined}
                onClick={() => setActiveIndex(index)}
              />
            ))}
          </div>
        </>
      ) : null}
    </section>
  );
}
