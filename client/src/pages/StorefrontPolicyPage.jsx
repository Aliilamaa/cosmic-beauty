import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import PageTitle from "../components/PageTitle.jsx";
import * as storefrontApi from "../services/storefrontApi.js";

export default function StorefrontPolicyPage({ slug, fallbackTitle }) {
  const [searchParams] = useSearchParams();
  const version = searchParams.get("version") ?? undefined;
  const [retryCount, setRetryCount] = useState(0);
  const [state, setState] = useState(null);
  const requestKey = JSON.stringify([slug, version, retryCount]);
  const loading = state?.requestKey !== requestKey;
  const policy = loading ? null : state.policy;
  const unpublished = !loading && state.unpublished;
  const error = loading ? "" : state.error;

  useEffect(() => {
    let active = true;
    storefrontApi.getPolicyContent(slug, version).then(
      (result) => {
        if (!active) return;
        setState({ requestKey, policy: result.policy });
      },
      (requestError) => {
        if (!active) return;
        setState({
          requestKey,
          unpublished: requestError.code === "CONTENT_POLICY_UNPUBLISHED",
          error:
            requestError.code === "CONTENT_POLICY_UNPUBLISHED"
              ? ""
              : requestError.message,
        });
      }
    );
    return () => {
      active = false;
    };
  }, [slug, version, requestKey]);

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
            <button
              type="button"
              onClick={() => setRetryCount((count) => count + 1)}
            >
              Try again
            </button>
          </section>
        ) : null}
        {policy ? (
          <article className="storefront-policy">
            <h1>{policy.title}</h1>
            {slug === "privacy" ? (
              <p className="storefront-policy-date">
                Last updated{" "}
                <time dateTime={policy.createdAt}>
                  {new Date(policy.createdAt).toLocaleDateString()}
                </time>
              </p>
            ) : null}
            <div className="plain-text-content">{policy.body}</div>
          </article>
        ) : null}
      </main>
    </>
  );
}
