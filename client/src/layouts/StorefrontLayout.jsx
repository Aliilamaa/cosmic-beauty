import { createContext, useContext, useEffect, useState } from "react";
import { Outlet } from "react-router-dom";
import StorefrontHeader from "../components/StorefrontHeader.jsx";
import StorefrontFooter from "../components/StorefrontFooter.jsx";
import * as storefrontApi from "../services/storefrontApi.js";

/**
 * The storefront shell.
 *
 * Every public route renders inside this layout, so the header, footer and
 * skip link exist once rather than being reassembled by ten pages. That is
 * what fixes the defect this phase exists for: a page that is loading or has
 * failed can no longer take the navigation and the footer down with it,
 * because it never owned them.
 *
 * Shell data is deliberately isolated from page data. If it never arrives the
 * shell still renders every fixed destination -- wordmark, Shop, About,
 * Search, Cart, Track Order -- and only the dynamic parts (taxonomy, contact
 * details, social link, policy links) are absent. A customer is never left
 * without a way out of the page they are on.
 */

const EMPTY_SHELL = Object.freeze({
  categories: [],
  brands: [],
  storeDetails: null,
  publishedPolicySlugs: [],
  // No announcement copy is shipped: none is configured, and the shell must
  // not invent a marketing claim. The header renders the utility row without
  // one until approved content exists.
  announcement: null,
});

const StorefrontShellContext = createContext(EMPTY_SHELL);

// eslint-disable-next-line react-refresh/only-export-components
export function useStorefrontShell() {
  return useContext(StorefrontShellContext);
}

export default function StorefrontLayout() {
  const [shell, setShell] = useState(EMPTY_SHELL);

  useEffect(() => {
    let active = true;
    // Reuses the existing landing payload rather than adding an endpoint.
    // A dedicated lightweight shell endpoint would be leaner -- recorded as
    // technical debt, deliberately not built here.
    //
    // Wrapped in Promise.resolve so a request that fails synchronously is a
    // rejection like any other: the shell degrades, it never fails to render.
    Promise.resolve()
      .then(() => storefrontApi.getLanding())
      .then(
        (data) => {
          if (!active) return;
          setShell({
            categories: data?.categories ?? [],
            brands: data?.brands ?? [],
            storeDetails: data?.storeDetails ?? null,
            publishedPolicySlugs: data?.publishedPolicySlugs ?? [],
            announcement: null,
          });
        },
        () => {
          // A shell-data failure degrades the dynamic parts and nothing else.
          // There is no error surface here on purpose: the customer came for the
          // page, and the page reports its own failures.
          if (active) setShell(EMPTY_SHELL);
        }
      );
    return () => {
      active = false;
    };
  }, []);

  return (
    <StorefrontShellContext.Provider value={shell}>
      <div className="storefront-page">
        <a className="storefront-skip-link" href="#main">
          Skip to main content
        </a>
        <StorefrontHeader
          categories={shell.categories}
          brands={shell.brands}
          instagramUrl={shell.storeDetails?.instagramUrl}
          announcement={shell.announcement}
        />
        <Outlet />
        <StorefrontFooter
          storeDetails={shell.storeDetails}
          publishedPolicySlugs={shell.publishedPolicySlugs}
        />
      </div>
    </StorefrontShellContext.Provider>
  );
}
