import { useState } from "react";
import { storefrontImageUrl } from "../services/storefrontApi.js";

export default function ProductGallery({
  images,
  productName,
  selectedImageId,
}) {
  const [chosenId, setChosenId] = useState(
    selectedImageId ?? images[0]?.id ?? null
  );
  const current = images.find(({ id }) => id === chosenId) ?? images[0];
  return (
    <section className="storefront-product-gallery" aria-label="Product images">
      <div className="storefront-product-main-image">
        {current ? (
          <img
            src={storefrontImageUrl(current.id, "main", current.version)}
            alt={current.altText || productName}
            width="900"
            height="1080"
          />
        ) : (
          <span className="storefront-image-placeholder">COSMIC BEAUTY</span>
        )}
      </div>
      {images.length > 1 ? (
        <div
          className="storefront-product-thumbnails"
          aria-label="Choose product image"
        >
          {images.map((image, index) => (
            <button
              key={image.id}
              type="button"
              aria-label={`View image ${index + 1} of ${images.length}`}
              aria-pressed={image.id === current?.id}
              onClick={() => setChosenId(image.id)}
            >
              <img
                src={storefrontImageUrl(image.id, "thumbnail", image.version)}
                alt=""
                width="96"
                height="112"
                loading="lazy"
              />
            </button>
          ))}
        </div>
      ) : null}
    </section>
  );
}
