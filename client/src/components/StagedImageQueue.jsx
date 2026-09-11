import { FAILED, STAGED, UPLOADING } from "../utils/stagedImages.js";

/* Same drawing conventions as AdminIcon (24 grid, 1.6 stroke, currentColor,
   decorative): the sprite has no minus, and one <path> is not worth a new
   shared module. */
function MinusIcon() {
  return (
    <svg
      className="admin-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M5 12h14" />
    </svg>
  );
}

const STATE_LABEL = {
  [STAGED]: "Pending",
  [UPLOADING]: "Uploading…",
  [FAILED]: "Failed",
};

/**
 * Images chosen before they could be uploaded.
 *
 * On New Product there is no product id to upload against, so files wait
 * here until the first save creates the product. It also holds anything that
 * failed on the way up, on either screen -- a failed entry stays put with a
 * Retry rather than vanishing and taking the merchant's file with it.
 *
 * Presentational only: the page owns the queue and every transition, because
 * the queue has to survive this component unmounting when /new becomes
 * /:id.
 */
export default function StagedImageQueue({
  entries,
  remaining,
  busy = false,
  productExists = false,
  onPick,
  onAltTextChange,
  onRetry,
  onRetryAll,
  onRemove,
}) {
  const failedCount = entries.filter((entry) => entry.state === FAILED).length;
  const atCapacity = remaining <= 0;

  return (
    <div className="staged-queue">
      <div className="staged-queue-bar">
        <label
          className="staged-queue-pick media-upload-dropzone"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            if (!busy && !atCapacity) onPick([...event.dataTransfer.files]);
          }}
        >
          <strong>Drop images here or click to select</strong>
          <span>JPEG, PNG, or WebP · 3 MB maximum per image</span>
          <input
            className="visually-hidden"
            type="file"
            accept="image/jpeg,image/png,image/webp"
            multiple
            disabled={busy || atCapacity}
            onChange={(event) => {
              onPick([...event.target.files]);
              /* Re-picking the same file must fire change again. */
              event.target.value = "";
            }}
          />
        </label>
        <p className="staged-queue-capacity">
          {atCapacity
            ? "Image limit reached."
            : `${remaining} more image${remaining === 1 ? "" : "s"} can be added.`}
        </p>
        {/* Says why nothing has uploaded yet, so a queue full of "Pending"
            on a new product reads as expected rather than as stuck. Shown
            before anything is picked too, so the rule is known up front. */}
        {!productExists ? (
          <p className="staged-queue-note">
            Images will upload when the product is saved.
          </p>
        ) : null}
        {/* Retry uploads against a product id, so it cannot do anything
            before the first save -- no dead action on that screen. */}
        {productExists && failedCount > 1 ? (
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={onRetryAll}
          >
            Retry all failed
          </button>
        ) : null}
      </div>

      {entries.length ? (
        <>
          <h3 className="staged-queue-heading" id="staged-queue-heading">
            {productExists ? "Waiting to upload" : "Ready to upload on save"}
          </h3>
          <ul
            className="staged-queue-list"
            aria-labelledby="staged-queue-heading"
          >
          {entries.map((entry) => (
            <li
              key={entry.clientId}
              className={`staged-queue-item is-${entry.state}`}
            >
              <div className="staged-queue-preview">
                {entry.previewUrl ? (
                  <img src={entry.previewUrl} alt="" />
                ) : (
                  <span aria-hidden="true" />
                )}
                {/* State is carried by text, never by colour alone. */}
                <span className={`staged-queue-state is-${entry.state}`}>
                  {STATE_LABEL[entry.state]}
                </span>
              </div>

              <div className="staged-queue-copy">
                <p className="staged-queue-filename" title={entry.file.name}>
                  {entry.file.name}
                </p>
                <label className="staged-queue-alt">
                  <span>Alt text</span>
                  <input
                    type="text"
                    value={entry.altText}
                    maxLength={160}
                    required
                    disabled={busy || entry.state === UPLOADING}
                    onChange={(event) =>
                      onAltTextChange(entry.clientId, event.target.value)
                    }
                  />
                </label>
                {entry.error ? (
                  <p className="field-error" role="alert">
                    {entry.error}
                  </p>
                ) : null}
              </div>

              <div className="inline-actions staged-queue-actions">
                {productExists && entry.state === FAILED ? (
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => onRetry(entry.clientId)}
                  >
                    Retry
                  </button>
                ) : null}
                <button
                  type="button"
                  className="icon-minus-button"
                  disabled={busy || entry.state === UPLOADING}
                  aria-label={`Remove ${entry.file.name} from the queue`}
                  title={`Remove ${entry.file.name}`}
                  onClick={() => onRemove(entry.clientId)}
                >
                  <MinusIcon />
                </button>
              </div>
            </li>
          ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}
