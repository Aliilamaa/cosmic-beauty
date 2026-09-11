import { Link, useNavigate } from "react-router-dom";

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
  const navigate = useNavigate();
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
          <button
            type="button"
            className="storefront-footer-action"
            onClick={() => navigate("/shop")}
          >
            Shop
          </button>
          <button
            type="button"
            className="storefront-footer-action"
            onClick={() => navigate("/about")}
          >
            About Us
          </button>
          <button
            type="button"
            className="storefront-footer-action"
            onClick={() => navigate("/track-order")}
          >
            Track Order
          </button>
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
                {/* [glyph] DM US, the same pairing the header uses: the words
                    are the label, the glyph only says where the link goes. */}
                <a
                  className="storefront-footer-instagram-link"
                  href={instagramUrl}
                  target="_blank"
                  rel="noreferrer"
                  aria-label="DM us on Instagram"
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                    <rect x="3" y="3" width="18" height="18" rx="5" />
                    <circle cx="12" cy="12" r="4" />
                    <path d="M17.5 6.5h.01" />
                  </svg>
                  <span>DM US</span>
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
