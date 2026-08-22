import { useLocation } from "react-router-dom";
import UnavailableSection from "../components/UnavailableSection.jsx";
const names = {
  orders: "Orders",
  products: "Products",
  categories: "Categories",
  brands: "Brands",
  inventory: "Inventory",
  transactions: "Transactions",
  revenue: "Revenue",
  "website-content": "Website Content",
};
export default function UnavailableAdminSectionPage() {
  const section = useLocation().pathname.split("/").at(-1);
  return <UnavailableSection title={names[section] || "Section"} />;
}
