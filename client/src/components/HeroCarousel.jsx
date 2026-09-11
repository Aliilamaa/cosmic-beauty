import { useNavigate } from "react-router-dom";
import {
  contentImageUrl,
  storefrontImageUrl,
} from "../services/storefrontApi.js";

/* The copy shown when no homepage record configures the hero. */
const HERO_FALLBACK = {
  kicker: "AUTHENTIC BEAUTY, CURATED IN LEBANON",
  heading: "COSMIC BEAUTY",
  supportingText: "Makeup • Skincare • Haircare • Supplements • Body Care",
  ctaPath: "/shop",
  ctaLabel: "SHOP NOW",
};

/**
 * The homepage hero: one full-width editorial image with the copy set over
 * its left side.
 *
 * It was a carousel. It is not one any more -- no auto-advance, no arrows,
 * no indicators, no pause, no swipe -- because a single deliberate image is
 * the composition this storefront wants, and every one of those controls
 * existed only to serve rotation. `slides` is still accepted so the caller
 * does not change: the first entry is the artwork when no homepage record
 * supplies one.
 *
 * Two sources, one presentation. A configured `homepage.heroImage` is
 * editorial artwork chosen for this slot; the fallback is the first hero
 * product. Both fill the band with `object-fit: cover`, so the hero is
 * always a complete image rather than a picture floating in a panel.
 */
export default function HeroCarousel({ slides = [], homepage = null }) {
  const navigate = useNavigate();
  const managed = homepage?.heroImage ?? null;
  const slide = slides[0] ?? null;

  /* Alt text differs by source, because the two sources mean different
     things. A managed hero image is editorial artwork an admin chose and
     described for this slot, so their description is the one that belongs
     to it. The fallback is a catalogue photograph borrowed as a backdrop --
     the heading beside it already names the shop, and announcing a product
     the customer cannot act on from here would be noise. */
  const artwork = managed
    ? {
        src: contentImageUrl(managed.id, "main", homepage.version),
        alt: managed.altText ?? "",
      }
    : slide
      ? {
          src: storefrontImageUrl(
            slide.primaryImage.id,
            "main",
            slide.primaryImage.version
          ),
          alt: "",
        }
      : null;

  const copy = {
    kicker: homepage?.kicker || HERO_FALLBACK.kicker,
    heading: homepage?.heading || HERO_FALLBACK.heading,
    supportingText: homepage?.supportingText || HERO_FALLBACK.supportingText,
    ctaPath: homepage?.ctaPath || HERO_FALLBACK.ctaPath,
    ctaLabel: homepage?.ctaLabel || HERO_FALLBACK.ctaLabel,
  };

  return (
    /* No aria-label, deliberately. Naming a <section> promotes it to a
       region landmark, and a hero does not need one: it already contains
       the page's h1, which is what a screen-reader user navigates to. The
       label only added a second, vaguer way to find the same thing. */
    <section
      className={`storefront-hero${managed ? " storefront-managed-hero" : ""}`}
    >
      {artwork ? (
        <img
          className="storefront-hero-image"
          src={artwork.src}
          alt={artwork.alt}
          width="2400"
          height="1000"
          fetchPriority="high"
        />
      ) : (
        <div className="storefront-hero-placeholder" aria-hidden="true" />
      )}
      <div className="storefront-hero-content">
        <p className="storefront-kicker">{copy.kicker}</p>
        <h1>{copy.heading}</h1>
        <p className="plain-text-content">{copy.supportingText}</p>
        <button
          type="button"
          className="storefront-primary-action"
          onClick={() => navigate(copy.ctaPath)}
        >
          {copy.ctaLabel}
        </button>
      </div>
    </section>
  );
}
