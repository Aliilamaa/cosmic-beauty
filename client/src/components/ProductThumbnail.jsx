import { productImageUrl } from "../services/catalogApi.js";

export default function ProductThumbnail({
  image,
  productName,
  size = "list",
  lazy = true,
}) {
  const className = `product-thumbnail product-thumbnail-${size}`;
  if (!image)
    return (
      <span
        className={`${className} product-thumbnail-placeholder`}
        role="img"
        aria-label={`No primary image for ${productName}`}
      >
        <span aria-hidden="true">No image</span>
      </span>
    );
  return (
    <img
      className={className}
      src={productImageUrl(image.id, "thumbnail", image.version)}
      alt={image.altText || `${productName} primary image`}
      loading={lazy ? "lazy" : "eager"}
      decoding="async"
    />
  );
}
