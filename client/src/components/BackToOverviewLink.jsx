import { useLocation, useNavigate } from "react-router-dom";
import AdminIcon from "./AdminIcon.jsx";

/**
 * Only renders when this page was reached by following an Overview stat
 * card (that Link sets state:{fromOverview:true}) -- there is nothing to
 * "go back" to otherwise. navigate(-1) is real browser/history back, so
 * whatever filters or scroll position Overview itself had are exactly as
 * the admin left them, not a fresh reconstruction of the URL.
 *
 * Shown at every width. It used to be CSS-restricted to mobile only, on
 * the theory that desktop already has the sidebar's Overview link -- that
 * made the button invisible on desktop even when this component and its
 * state were both working correctly.
 */
export default function BackToOverviewLink() {
  const location = useLocation();
  const navigate = useNavigate();
  if (!location.state?.fromOverview) return null;
  return (
    /* A button, not a Link: this is real history back, so whatever
       filters and scroll position Overview had are restored rather than
       reconstructed. It wears the shared back-link style anyway -- the
       control reads the same to the admin whichever element implements
       it. */
    <button
      type="button"
      className="admin-back-link admin-back-to-overview"
      onClick={() => navigate(-1)}
    >
      <AdminIcon name="chevron" className="admin-back-link-icon" />
      Back to Overview
    </button>
  );
}
