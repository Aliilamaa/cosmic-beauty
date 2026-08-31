import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  contentImageUrl,
  storefrontImageUrl,
} from "../services/storefrontApi.js";

const AUTO_ADVANCE_MS = 7000;
const SWIPE_THRESHOLD_PX = 45;

export default function HeroCarousel({ slides = [], homepage = null }) {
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
    if (homepage?.heroImage || paused || reducedMotion || slideCount < 2)
      return undefined;
    const interval = window.setInterval(() => move(1), AUTO_ADVANCE_MS);
    return () => window.clearInterval(interval);
  }, [homepage?.heroImage, move, paused, reducedMotion, slideCount]);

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

  if (homepage?.heroImage) {
    return (
      <section className="storefront-hero-carousel storefront-managed-hero">
        <div className="storefront-hero-viewport">
          <img
            src={contentImageUrl(
              homepage.heroImage.id,
              "main",
              homepage.version
            )}
            alt={homepage.heroImage.altText}
            width="1800"
            height="760"
            fetchPriority="high"
          />
        </div>
        <div className="storefront-hero-wordmark" aria-hidden="true">
          {homepage.heading}
        </div>
        <div className="storefront-hero-content">
          {homepage.kicker ? (
            <p className="storefront-kicker">{homepage.kicker}</p>
          ) : null}
          <h1>{homepage.heading}</h1>
          {homepage.supportingText ? (
            <p className="plain-text-content">{homepage.supportingText}</p>
          ) : null}
          <Link className="storefront-primary-action" to={homepage.ctaPath}>
            {homepage.ctaLabel}
          </Link>
        </div>
      </section>
    );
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
        {homepage?.heading ?? "COSMIC BEAUTY"}
      </div>
      <div className="storefront-hero-content">
        {(homepage?.kicker ?? "AUTHENTIC BEAUTY, CURATED IN LEBANON") ? (
          <p className="storefront-kicker">
            {homepage?.kicker ?? "AUTHENTIC BEAUTY, CURATED IN LEBANON"}
          </p>
        ) : null}
        <h1>{homepage?.heading ?? "COSMIC BEAUTY"}</h1>
        {(homepage?.supportingText ??
        "Makeup • Skincare • Haircare • Supplements • Body Care") ? (
          <p className="plain-text-content">
            {homepage?.supportingText ??
              "Makeup • Skincare • Haircare • Supplements • Body Care"}
          </p>
        ) : null}
        <Link
          className="storefront-primary-action"
          to={homepage?.ctaPath ?? "/shop"}
        >
          {homepage?.ctaLabel ?? "SHOP NOW"}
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
