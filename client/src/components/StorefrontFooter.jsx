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

export default function StorefrontFooter({
  storeDetails,
  publishedPolicySlugs = [],
}) {
  const instagramUrl = storeDetails?.instagramUrl;
  const visiblePolicySlugs = publishedPolicySlugs.filter(
    (slug) => POLICY_LINKS[slug]
  );

  return (
    <footer id="contact" className="storefront-footer">
      <div>
        <h2>COSMIC BEAUTY</h2>
        <p>Authentic beauty, thoughtfully curated.</p>
      </div>
      <nav aria-label="Footer navigation">
        <h3>EXPLORE</h3>
        <Link to="/shop">Shop</Link>
        <Link to="/about">About Us</Link>
        <Link to="/#contact">Contact Us</Link>
        <Link to="/track-order">Track Order</Link>
      </nav>
      {visiblePolicySlugs.length ? (
        <nav aria-label="Legal policies">
          <h3>LEGAL</h3>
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
      <div>
        <h3>CONTACT</h3>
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
    </footer>
  );
}
