import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import StorefrontFooter from "../components/StorefrontFooter.jsx";
import StorefrontHeader from "../components/StorefrontHeader.jsx";
import * as storefrontApi from "../services/storefrontApi.js";

export default function StorefrontMessagePage({ title, message }) {
  const [shell, setShell] = useState(null);

  useEffect(() => {
    let active = true;
    storefrontApi.getLanding().then(
      (data) => active && setShell(data),
      () => active && setShell(null)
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
      <main className="storefront-state storefront-state-page">
        <span className="storefront-state-mark" aria-hidden="true" />
        <h1>{title}</h1>
        <p>{message}</p>
        <Link to="/shop">Continue Shopping</Link>
      </main>
      <StorefrontFooter
        storeDetails={shell?.storeDetails}
        publishedPolicySlugs={shell?.publishedPolicySlugs}
      />
    </div>
  );
}
