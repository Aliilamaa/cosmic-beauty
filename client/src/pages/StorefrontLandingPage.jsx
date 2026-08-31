import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import DiscoveryCarousel from "../components/DiscoveryCarousel.jsx";
import HeroCarousel from "../components/HeroCarousel.jsx";
import StorefrontFooter from "../components/StorefrontFooter.jsx";
import StorefrontHeader from "../components/StorefrontHeader.jsx";
import StorefrontProductCard from "../components/StorefrontProductCard.jsx";
import * as storefrontApi from "../services/storefrontApi.js";
import "../styles/storefront.css";

const CATEGORY_NAMES = [
  "Makeup",
  "Skincare",
  "Haircare",
  "Supplements",
  "Body Care",
];

const EMPTY_LANDING = Object.freeze({
  categories: [],
  brands: [],
  featuredProducts: [],
  discoveryProducts: [],
  heroSlides: [],
  storeDetails: null,
  homepage: null,
  publishedPolicySlugs: [],
});

export default function StorefrontLandingPage() {
  const [landing, setLanding] = useState(EMPTY_LANDING);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setLanding(await storefrontApi.getLanding());
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    storefrontApi.getLanding().then(
      (result) => {
        if (!active) return;
        setLanding(result);
        setLoading(false);
      },
      (requestError) => {
        if (!active) return;
        setError(requestError.message);
        setLoading(false);
      }
    );
    return () => {
      active = false;
    };
  }, []);

  const categories = CATEGORY_NAMES.map((name) =>
    landing.categories.find(
      (category) =>
        !category.parentSlug &&
        category.name.toLowerCase() === name.toLowerCase()
    )
  ).filter(Boolean);
  const instagramUrl = landing.storeDetails?.instagramUrl;

  return (
    <div className="storefront-page">
      <StorefrontHeader
        categories={landing.categories}
        brands={landing.brands}
        instagramUrl={instagramUrl}
      />
      <main>
        <HeroCarousel slides={landing.heroSlides} homepage={landing.homepage} />

        {loading ? (
          <section
            className="storefront-state storefront-state-loading"
            role="status"
          >
            <span aria-hidden="true" />
            <p>Curating the collection…</p>
          </section>
        ) : null}
        {error ? (
          <section
            className="storefront-state storefront-state-panel"
            role="alert"
          >
            <span className="storefront-state-mark" aria-hidden="true" />
            <h2>Our collection is taking a moment</h2>
            <p>We couldn’t load the collection. {error}</p>
            <button type="button" onClick={() => void load()}>
              Try again
            </button>
          </section>
        ) : null}

        {!loading && !error ? (
          <>
            <section
              className="storefront-section"
              aria-labelledby="categories-heading"
            >
              <div className="storefront-section-heading">
                <h2 id="categories-heading">SHOP BY CATEGORY</h2>
              </div>
              {categories.length ? (
                <div className="storefront-category-grid">
                  {categories.map((category) => (
                    <Link
                      key={category.slug}
                      className="storefront-category-card"
                      to={`/shop?category=${category.slug}`}
                    >
                      <span className="storefront-category-image">
                        {category.representativeImage ? (
                          <img
                            src={storefrontApi.storefrontImageUrl(
                              category.representativeImage.id,
                              "thumbnail",
                              category.representativeImage.version
                            )}
                            alt=""
                            width="300"
                            height="360"
                            loading="lazy"
                          />
                        ) : (
                          <span
                            className="storefront-image-placeholder"
                            aria-hidden="true"
                          >
                            {category.name.slice(0, 1)}
                          </span>
                        )}
                      </span>
                      <span>{category.name.toUpperCase()}</span>
                    </Link>
                  ))}
                </div>
              ) : (
                <p className="storefront-empty">Categories are coming soon.</p>
              )}
            </section>

            <section
              className="storefront-section"
              aria-labelledby="featured-heading"
            >
              <div className="storefront-section-heading">
                <h2 id="featured-heading">FEATURED PRODUCTS</h2>
              </div>
              {landing.featuredProducts.length ? (
                <div className="storefront-product-grid">
                  {landing.featuredProducts.map((product) => (
                    <StorefrontProductCard
                      key={product.slug}
                      product={product}
                    />
                  ))}
                </div>
              ) : (
                <p className="storefront-empty">
                  Featured products are coming soon.
                </p>
              )}
            </section>

            <DiscoveryCarousel products={landing.discoveryProducts} />

            <section
              className="storefront-brands"
              aria-labelledby="brands-heading"
            >
              <div className="storefront-section-heading">
                <h2 id="brands-heading">BRANDS</h2>
              </div>
              {landing.brands.length ? (
                <div className="storefront-brand-grid">
                  {landing.brands.map((brand) => (
                    <Link key={brand.slug} to={`/shop?brand=${brand.slug}`}>
                      {brand.name}
                    </Link>
                  ))}
                </div>
              ) : (
                <p className="storefront-empty">
                  Our brand collection is coming soon.
                </p>
              )}
            </section>
          </>
        ) : null}
      </main>
      <StorefrontFooter
        storeDetails={landing.storeDetails}
        publishedPolicySlugs={landing.publishedPolicySlugs}
      />
    </div>
  );
}
