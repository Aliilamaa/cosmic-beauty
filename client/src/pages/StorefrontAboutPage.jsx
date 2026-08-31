import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import StorefrontFooter from "../components/StorefrontFooter.jsx";
import StorefrontHeader from "../components/StorefrontHeader.jsx";
import * as storefrontApi from "../services/storefrontApi.js";
import "../styles/storefront.css";

export default function StorefrontAboutPage() {
  const [shell, setShell] = useState(null);
  const [about, setAbout] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [landing, result] = await Promise.all([
        storefrontApi.getLanding(),
        storefrontApi.getAboutContent(),
      ]);
      setShell(landing);
      setAbout(result.about);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([
      storefrontApi.getLanding(),
      storefrontApi.getAboutContent(),
    ]).then(
      ([landing, result]) => {
        if (!active) return;
        setShell(landing);
        setAbout(result.about);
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

  return (
    <div className="storefront-page">
      <StorefrontHeader
        categories={shell?.categories ?? []}
        brands={shell?.brands ?? []}
        instagramUrl={shell?.storeDetails?.instagramUrl}
      />
      <main className="storefront-content-page">
        {loading ? <p role="status">Loading our story…</p> : null}
        {error ? (
          <section
            role="alert"
            className="storefront-state storefront-state-panel"
          >
            <h1>Our story is taking a moment</h1>
            <p>{error}</p>
            <button type="button" onClick={() => void load()}>
              Try again
            </button>
          </section>
        ) : null}
        {!loading && !error && about ? (
          <article className="storefront-editorial">
            <div>
              <h1>{about.heading}</h1>
              <div className="plain-text-content">{about.body}</div>
            </div>
            {about.image ? (
              <img
                src={storefrontApi.contentImageUrl(
                  about.image.id,
                  "main",
                  about.version
                )}
                alt={about.image.altText}
              />
            ) : null}
          </article>
        ) : null}
        {!loading && !error && !about ? (
          <section className="storefront-state storefront-state-page">
            <span className="storefront-state-mark" aria-hidden="true" />
            <h1>About Cosmic Beauty</h1>
            <p>Our story is coming soon.</p>
            <Link to="/shop">Continue Shopping</Link>
          </section>
        ) : null}
      </main>
      <StorefrontFooter
        storeDetails={shell?.storeDetails}
        publishedPolicySlugs={shell?.publishedPolicySlugs}
      />
    </div>
  );
}
