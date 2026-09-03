import { Link } from "react-router-dom";

const POLICY_LINKS = {
  delivery: ["Delivery", "/delivery-policy"],
  "cancellation-refund": [
    "Cancellation & Refund",
    "/cancellation-refund-policy",
  ],
  privacy: ["Privacy", "/privacy-policy"],
  terms: ["Terms", "/terms"],
};

/**
 * The shell footer.
 *
 * The grid previously declared three columns for four children, so Contact
 * fell onto a second row behind a 3rem gap whenever policies were published.
 * It now sizes itself from its content, and every optional block is omitted
 * rather than rendered empty -- no contact detail, handle or legal wording is
 * invented here; all of it comes from configured store data.
 */
export default function StorefrontFooter({
  storeDetails,
  publishedPolicySlugs = [],
}) {
  const instagramUrl = storeDetails?.instagramUrl;
  const visiblePolicySlugs = publishedPolicySlugs.filter(
    (slug) => POLICY_LINKS[slug]
  );
  const hasContact = Boolean(
    storeDetails?.supportEmail || storeDetails?.businessPhone || instagramUrl
  );

  return (
    <footer id="contact" className="storefront-footer">
      <div className="storefront-footer-inner">
        <div className="storefront-footer-brand">
          <span className="storefront-footer-wordmark">Cosmic Beauty</span>
        </div>

        <nav aria-label="Footer navigation">
          <h2>Explore</h2>
          <Link to="/shop">Shop</Link>
          <Link to="/shop?sort=newest">New Arrivals</Link>
          <Link to="/about">About Us</Link>
          <Link to="/track-order">Track Order</Link>
        </nav>

        {visiblePolicySlugs.length ? (
          <nav aria-label="Legal policies">
            <h2>Legal</h2>
            {visiblePolicySlugs.map((slug) => {
              const [label, path] = POLICY_LINKS[slug];
              return (
                <Link key={slug} to={path}>
                  {label}
                </Link>
              );
            })}
          </nav>
        ) : null}

        {hasContact ? (
          <div className="storefront-footer-contact">
            <h2>Contact</h2>
            {storeDetails?.supportEmail ? (
              <a href={`mailto:${storeDetails.supportEmail}`}>
                {storeDetails.supportEmail}
              </a>
            ) : null}
            {storeDetails?.businessPhone ? (
              <a href={`tel:${storeDetails.businessPhone}`}>
                {storeDetails.businessPhone}
              </a>
            ) : null}
            {instagramUrl ? (
              <div className="storefront-footer-instagram">
                <span>Need help choosing a product?</span>
                <a href={instagramUrl} target="_blank" rel="noreferrer">
                  DM us on Instagram →
                </a>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="storefront-footer-base">
        <small>© {new Date().getFullYear()} Cosmic Beauty</small>
      </div>
    </footer>
  );
}
