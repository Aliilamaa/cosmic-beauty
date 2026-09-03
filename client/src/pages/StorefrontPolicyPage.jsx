import { useCallback, useEffect, useState } from "react";
import PageTitle from "../components/PageTitle.jsx";
import * as storefrontApi from "../services/storefrontApi.js";

export default function StorefrontPolicyPage({ slug, fallbackTitle }) {
  const [policy, setPolicy] = useState(null);
  const [unpublished, setUnpublished] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    setUnpublished(false);
    try {
      const result = await storefrontApi.getPolicyContent(slug);
      setPolicy(result.policy);
    } catch (requestError) {
      if (requestError.code === "CONTENT_POLICY_UNPUBLISHED") {
        setUnpublished(true);
      } else {
        setError(requestError.message);
      }
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    let active = true;
    storefrontApi.getPolicyContent(slug).then(
      (result) => {
        if (!active) return;
        setPolicy(result.policy);
        setLoading(false);
      },
      (requestError) => {
        if (!active) return;
        if (requestError.code === "CONTENT_POLICY_UNPUBLISHED") {
          setUnpublished(true);
        } else {
          setError(requestError.message);
        }
        setLoading(false);
      }
    );
    return () => {
      active = false;
    };
  }, [slug]);

  return (
    <>
      <PageTitle section={policy?.title || fallbackTitle} />
      <main id="main" className="storefront-content-page">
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
    </>
  );
}
