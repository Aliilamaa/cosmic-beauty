import { Link } from "react-router-dom";

/**
 * The Cosmic Beauty identity in the shell is live text, not an image.
 *
 * The approved artwork is a portrait line-art illustration carrying no
 * lettering, whose strokes are roughly 0.4% of its width -- at the height a
 * header bar allows they fall below a device pixel. Set in Cormorant
 * Garamond it stays sharp at any density, is selectable and translatable,
 * costs no bytes, and actually names the shop. Illustration integration is
 * reserved for formats that can carry it.
 */
export default function BrandWordmark({ as: Tag = "span" }) {
  return (
    <Link
      className="storefront-wordmark"
      to="/"
      aria-label="Cosmic Beauty home"
    >
      <Tag>Cosmic Beauty</Tag>
    </Link>
  );
}
