import { Link } from "react-router-dom";
import PageTitle from "../components/PageTitle.jsx";

export default function StorefrontMessagePage({ title, message }) {
  return (
    <>
      <PageTitle section={title} />
      <main id="main" className="storefront-state storefront-state-page">
        <span className="storefront-state-mark" aria-hidden="true" />
        <h1>{title}</h1>
        <p>{message}</p>
        <Link to="/shop">Continue Shopping</Link>
      </main>
    </>
  );
}
