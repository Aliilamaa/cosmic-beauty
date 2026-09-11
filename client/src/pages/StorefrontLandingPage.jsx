import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import BrandLogoGrid from "../components/BrandLogoGrid.jsx";
import { hasStorefrontLogo } from "../utils/storefrontBrandLogo.js";
import DiscoveryCarousel from "../components/DiscoveryCarousel.jsx";
import HeroCarousel from "../components/HeroCarousel.jsx";
import PageTitle from "../components/PageTitle.jsx";
import StorefrontProductCard from "../components/StorefrontProductCard.jsx";
import * as storefrontApi from "../services/storefrontApi.js";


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
  const navigate = useNavigate();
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

  // Shop by Category follows the configured taxonomy: active top-level
  // categories in the order the Admin set them, with no names baked in here.
  const categories = landing.categories
    .filter((category) => !category.parentSlug)
    .sort((left, right) => left.displayOrder - right.displayOrder);

  // Asked here as well as inside BrandLogoGrid so the section can choose
  // between the row and its empty state. The grid returns null when nothing
  // matches, which would otherwise leave a heading standing over nothing --
  // and this uses the grid's own upload-then-pack resolution, so a brand
  // whose only logo is an upload still counts.
  const matchedBrands = landing.brands.filter(hasStorefrontLogo);

  return (
    <>
      <PageTitle />
      <main id="main">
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
            {categories.length ? (
              <DiscoveryCarousel
                items={categories}
                getKey={(category) => category.slug}
                heading="SHOP BY CATEGORY"
                headingId="categories-heading"
                trackAriaLabel="Shop by category carousel"
                trackClassName="storefront-carousel-track storefront-category-track"
                prevLabel="Previous categories"
                nextLabel="Next categories"
                autoplay={false}
                renderItem={(category) => (
                  <button
                    type="button"
                    className="storefront-category-card"
                    onClick={() => navigate(`/shop?category=${category.slug}`)}
                  >
                    <span className="storefront-category-image">
                      {category.image ? (
                        <img
                          src={storefrontApi.categoryImageUrl(
                            category.image.id,
                            "thumbnail"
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
                  </button>
                )}
              />
            ) : (
              <section
                className="storefront-section"
                aria-labelledby="categories-heading"
              >
                <div className="storefront-section-heading">
                  <h2 id="categories-heading">SHOP BY CATEGORY</h2>
                </div>
                <p className="storefront-empty">Categories are coming soon.</p>
              </section>
            )}

            {landing.featuredProducts.length ? (
              <DiscoveryCarousel
                items={landing.featuredProducts}
                getKey={(product) => product.slug}
                heading="FEATURED PRODUCTS"
                headingId="featured-heading"
                trackAriaLabel="Featured products carousel"
                prevLabel="Previous featured products"
                nextLabel="Next featured products"
                autoplay={false}
                renderItem={(product) => (
                  <StorefrontProductCard product={product} />
                )}
              />
            ) : (
              <section
                className="storefront-section"
                aria-labelledby="featured-heading"
              >
                <div className="storefront-section-heading">
                  <h2 id="featured-heading">FEATURED PRODUCTS</h2>
                </div>
                <p className="storefront-empty">
                  Featured products are coming soon.
                </p>
              </section>
            )}

            <DiscoveryCarousel
              items={landing.discoveryProducts}
              getKey={(product) => product.slug}
              heading="DISCOVER SOMETHING NEW"
              headingId="discovery-heading"
              trackAriaLabel="Discover products carousel"
              prevLabel="Previous products"
              nextLabel="Next products"
              renderItem={(product) => (
                <StorefrontProductCard product={product} />
              )}
            />

            <section
              className="storefront-brands"
              aria-labelledby="brands-heading"
            >
              <div className="storefront-section-heading">
                <h2 id="brands-heading">BRANDS</h2>
              </div>
              {/* Logos only. The name-tile grid that used to sit under this
                  carried every brand without artwork, which meant the row a
                  customer actually reads was a wall of set-in-Georgia text
                  rather than the logos it was introducing. Brands without a
                  matching asset are still reachable -- the category and
                  search filters return them, and /shop?brand= still works --
                  they are simply not advertised by a placeholder. */}
              {matchedBrands.length ? (
                <BrandLogoGrid brands={landing.brands} />
              ) : (
                <p className="storefront-empty">
                  Our brand collection is coming soon.
                </p>
              )}
            </section>
          </>
        ) : null}
      </main>
    </>
  );
}
