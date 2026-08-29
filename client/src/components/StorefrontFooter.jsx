import { Link } from "react-router-dom";

export default function StorefrontFooter({ storeDetails }) {
  const instagramUrl = storeDetails?.instagramUrl;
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
