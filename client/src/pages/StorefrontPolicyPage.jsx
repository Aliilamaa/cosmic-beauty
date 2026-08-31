import { useCallback, useEffect, useState } from "react";
import StorefrontFooter from "../components/StorefrontFooter.jsx";
import StorefrontHeader from "../components/StorefrontHeader.jsx";
import * as storefrontApi from "../services/storefrontApi.js";
import "../styles/storefront.css";

export default function StorefrontPolicyPage({ slug, fallbackTitle }) {
  const [shell, setShell] = useState(null);
  const [policy, setPolicy] = useState(null);
  const [unpublished, setUnpublished] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    setUnpublished(false);
    try {
      const [landing, result] = await Promise.all([
        storefrontApi.getLanding(),
        storefrontApi.getPolicyContent(slug),
      ]);
      setShell(landing);
      setPolicy(result.policy);
    } catch (requestError) {
      if (requestError.code === "CONTENT_POLICY_UNPUBLISHED") {
        setUnpublished(true);
      } else {
        setError(requestError.message);
      }
      try {
        setShell(await storefrontApi.getLanding());
      } catch {
        // The page still has a safe, empty navigation shell.
      }
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    let active = true;
    Promise.all([
      storefrontApi.getLanding(),
      storefrontApi.getPolicyContent(slug),
    ]).then(
      ([landing, result]) => {
        if (!active) return;
        setShell(landing);
        setPolicy(result.policy);
        setLoading(false);
      },
      async (requestError) => {
        if (!active) return;
        if (requestError.code === "CONTENT_POLICY_UNPUBLISHED") {
          setUnpublished(true);
        } else {
          setError(requestError.message);
        }
        try {
          const landing = await storefrontApi.getLanding();
          if (active) setShell(landing);
        } catch {
          // The page still has a safe, empty navigation shell.
        }
        if (active) setLoading(false);
      }
    );
    return () => {
      active = false;
    };
  }, [slug]);

  return (
    <div className="storefront-page">
      <StorefrontHeader
        categories={shell?.categories ?? []}
        brands={shell?.brands ?? []}
        instagramUrl={shell?.storeDetails?.instagramUrl}
      />
      <main className="storefront-content-page">
        {loading ? <p role="status">Loading policy…</p> : null}
        {unpublished ? (
          <section className="storefront-state storefront-state-page">
            <h1>{fallbackTitle}</h1>
            <p>This policy has not been published yet.</p>
          </section>
        ) : null}
        {error ? (
          <section
            role="alert"
            className="storefront-state storefront-state-panel"
          >
            <h1>Policy unavailable</h1>
            <p>{error}</p>
            <button type="button" onClick={() => void load()}>
              Try again
            </button>
          </section>
        ) : null}
        {policy ? (
          <article className="storefront-policy">
            <h1>{policy.title}</h1>
            <p className="storefront-policy-date">
              Last updated{" "}
              <time dateTime={policy.createdAt}>
                {new Date(policy.createdAt).toLocaleDateString()}
              </time>
            </p>
            <div className="plain-text-content">{policy.body}</div>
          </article>
        ) : null}
      </main>
      <StorefrontFooter
        storeDetails={shell?.storeDetails}
        publishedPolicySlugs={shell?.publishedPolicySlugs}
      />
    </div>
  );
}
