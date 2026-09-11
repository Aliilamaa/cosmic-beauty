import AdminIcon from "./AdminIcon.jsx";
import { adminCategoryImageUrl } from "../services/catalogApi.js";

/**
 * The cover slot on a top-level category card.
 *
 * Category-owned uploads use the authenticated Admin rendition. Categories
 * without one keep the existing neutral, honest placeholder.
 */
export default function CategoryCoverArt({ category }) {
  if (category?.image?.id)
    return (
      <div className="category-cover">
        <img
          src={adminCategoryImageUrl(category.image.id, "thumbnail")}
          alt=""
          loading="lazy"
        />
      </div>
    );
  return (
    <div className="category-cover category-cover-empty">
      <AdminIcon name="categories" />
      <span>No image</span>
    </div>
  );
}
