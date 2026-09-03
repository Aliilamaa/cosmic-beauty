// React 19 hoists a <title> rendered anywhere in the tree into the document
// head, so each route can name itself without a head-management dependency.
//
// The public storefront and the Admin console are deliberately different
// products here: a customer-facing tab must never read "Cosmic Beauty Admin".
const STOREFRONT_SITE = "Cosmic Beauty";
const ADMIN_SITE = "Cosmic Beauty Admin";

export default function PageTitle({ section = "", admin = false }) {
  const site = admin ? ADMIN_SITE : STOREFRONT_SITE;
  const label = String(section).trim();
  return <title>{label ? `${label} · ${site}` : site}</title>;
}
