import { slugify } from "./catalogValidation.js";

export function publicBrandSlugs(rows) {
  const bases = rows.map((row) => slugify(row.name));
  const counts = new Map();
  for (const base of bases) counts.set(base, (counts.get(base) ?? 0) + 1);
  return new Map(
    rows.map((row, index) => [
      row.id,
      counts.get(bases[index]) === 1
        ? bases[index]
        : `${bases[index]}-${String(row.id).slice(0, 8)}`,
    ])
  );
}

export function publicCategoryViews(rows) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const resolved = new Map();

  function resolve(row, visiting = new Set()) {
    if (resolved.has(row.id)) return resolved.get(row.id);
    if (visiting.has(row.id)) return null;
    visiting.add(row.id);
    const parent = row.parent_id ? byId.get(row.parent_id) : null;
    const parentView = parent ? resolve(parent, visiting) : null;
    const view = {
      id: row.id,
      name: row.name,
      slug: parentView
        ? `${parentView.slug}-${slugify(row.name)}`
        : slugify(row.name),
      parentSlug: parentView?.slug ?? null,
      displayOrder: row.display_order,
      image: row.image_id ? { id: row.image_id } : null,
    };
    visiting.delete(row.id);
    resolved.set(row.id, view);
    return view;
  }

  return rows.map((row) => resolve(row)).filter(Boolean);
}

export function publicStoreDetails(row) {
  return row
    ? {
        supportEmail: row.support_email,
        businessPhone: row.business_phone,
        instagramUrl: row.instagram_url,
      }
    : null;
}
