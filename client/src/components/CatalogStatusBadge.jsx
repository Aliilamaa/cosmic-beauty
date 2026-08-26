export default function CatalogStatusBadge({ status }) {
  return <span className={`status-badge status-${status}`}>{status}</span>;
}
