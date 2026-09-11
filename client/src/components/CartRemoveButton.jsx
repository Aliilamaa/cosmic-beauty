/**
 * The one trash control every cart surface uses to remove a line outright.
 *
 * Extracted from Checkout, which already had the approved treatment (a
 * compact 44px icon button, not a full-width text "Remove"): the Cart
 * Drawer and Cart page previously each rendered their own plain-text
 * version. One component means the three surfaces cannot drift again.
 */
export default function CartRemoveButton({
  productName,
  onClick,
  disabled = false,
  className = "",
}) {
  return (
    <button
      type="button"
      className={`storefront-cart-remove-button${className ? ` ${className}` : ""}`}
      aria-label={`Remove ${productName || "item"} from cart`}
      disabled={disabled}
      onClick={onClick}
    >
      <svg
        viewBox="0 0 24 24"
        width="18"
        height="18"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M4 7h16M9 7V4h6v3M6.5 7l1 14h9l1-14" />
        <path d="M10 11v6M14 11v6" />
      </svg>
    </button>
  );
}
