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
  const currentIndex = Math.max(
    0,
    images.findIndex(({ id }) => id === current?.id)
  );
  function move(direction) {
    if (images.length < 2) return;
    const index = (currentIndex + direction + images.length) % images.length;
    setChosenId(images[index].id);
  }
  return (
    <section
      className="storefront-product-gallery"
      aria-label="Product images"
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          move(event.key === "ArrowRight" ? 1 : -1);
        }
      }}
    >
      <div
        className="storefront-product-main-image"
        tabIndex={images.length > 1 ? 0 : undefined}
        aria-label={
          images.length > 1
            ? `Image ${currentIndex + 1} of ${images.length}. Use arrow keys to browse.`
            : undefined
        }
      >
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
        {images.length > 1 ? (
          <div className="storefront-product-gallery-controls">
            <button
              type="button"
              aria-label="Previous product image"
              onClick={() => move(-1)}
            >
              ←
            </button>
            <button
              type="button"
              aria-label="Next product image"
              onClick={() => move(1)}
            >
              →
            </button>
          </div>
        ) : null}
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
              aria-current={image.id === current?.id ? "true" : undefined}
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
