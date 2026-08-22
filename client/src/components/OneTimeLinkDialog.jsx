import { useEffect, useRef, useState } from "react";

export default function OneTimeLinkDialog({ url, onClose }) {
  const [copied, setCopied] = useState(false);
  const closeButtonRef = useRef(null);
  useEffect(() => {
    if (!url) return undefined;
    const previousFocus = document.activeElement;
    closeButtonRef.current?.focus();
    function handleKeyDown(event) {
      if (event.key === "Escape") onClose();
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      previousFocus?.focus?.();
    };
  }, [onClose, url]);
  if (!url) return null;
  async function copy() {
    await navigator.clipboard.writeText(url);
    setCopied(true);
  }
  return (
    <div className="dialog-backdrop" role="presentation">
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="link-title"
      >
        <h2 id="link-title">One-time password link</h2>
        <p>
          Deliver this link securely. It will not be shown again after closing.
        </p>
        <textarea readOnly value={url} aria-label="One-time password link" />
        <div className="button-row">
          <button type="button" onClick={copy}>
            {copied ? "Copied" : "Copy link"}
          </button>
          <button
            ref={closeButtonRef}
            type="button"
            className="secondary"
            onClick={onClose}
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
