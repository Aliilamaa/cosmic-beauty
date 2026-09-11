import { useNavigate } from "react-router-dom";
import PageTitle from "../components/PageTitle.jsx";

export default function StorefrontMessagePage({ title, message }) {
  const navigate = useNavigate();
  return (
    <>
      <PageTitle section={title} />
      <main id="main" className="storefront-state storefront-state-page">
        <span className="storefront-state-mark" aria-hidden="true" />
        <h1>{title}</h1>
        <p>{message}</p>
        <button
          type="button"
          className="storefront-secondary-action"
          onClick={() => navigate("/shop")}
        >
          Continue Shopping
        </button>
      </main>
    </>
  );
}
