import "dotenv/config";
import { createPool } from "../config/db.js";
import { loadDatabaseConfig } from "../config/env.js";
import { createCatalogBrandService } from "../services/catalogBrandService.js";
import { createCatalogCategoryService } from "../services/catalogCategoryService.js";

const EXPECTED_DATABASE = "cosmic_beauty";
const EXPECTED_ROLE = "cosmic_beauty_app";
const BRAND_NAMES = ["The INKEY List", "IT Cosmetics", "Hourglass"];
const CATEGORY_PATHS = [
  ["Makeup", "Face", "Setting Spray"],
  ["Supplements", "Sleep Support"],
];
const normalized = (value) => value.trim().toLowerCase();

const config = loadDatabaseConfig();
if (
  config.nodeEnvironment !== "development" ||
  config.database.database !== EXPECTED_DATABASE ||
  config.database.user !== EXPECTED_ROLE
)
  throw new Error("Refusing catalog reference remediation outside development");
const pool = createPool(config.database);
try {
  const identity = (
    await pool.query("SELECT current_database() database,current_user role")
  ).rows[0];
  if (
    identity.database !== EXPECTED_DATABASE ||
    identity.role !== EXPECTED_ROLE
  )
    throw new Error("Connected database identity is not approved");
  const actor = (
    await pool.query(
      "SELECT id,username FROM admin_users WHERE role='admin' AND is_active ORDER BY created_at,id LIMIT 1"
    )
  ).rows[0];
  if (!actor)
    throw new Error("An active Admin is required for audited changes");

  const brandService = createCatalogBrandService({ pool });
  const categoryService = createCatalogCategoryService({ pool });
  const brandsCreated = [];
  const brandsReused = [];
  const brandsActivated = [];
  for (const name of BRAND_NAMES) {
    const existing = (await brandService.listBrands()).find(
      (brand) => normalized(brand.name) === normalized(name)
    );
    if (!existing) {
      await brandService.createBrand({ name }, actor.id);
      brandsCreated.push(name);
    } else if (!existing.isActive) {
      await brandService.setBrandActive(
        existing.id,
        true,
        { version: existing.version },
        actor.id
      );
      brandsActivated.push(name);
    } else brandsReused.push(name);
  }

  const categoriesCreated = [];
  const categoriesReused = [];
  const categoriesActivated = [];
  for (const segments of CATEGORY_PATHS) {
    let parentId = null;
    for (const [index, name] of segments.entries()) {
      const fullPath = segments.slice(0, index + 1).join(" / ");
      const categories = await categoryService.listCategories();
      const existing = categories.find(
        (category) =>
          category.parentId === parentId &&
          normalized(category.name) === normalized(name)
      );
      if (existing) {
        if (!existing.isActive) {
          const activated = await categoryService.setCategoryActive(
            existing.id,
            true,
            { version: existing.version },
            actor.id
          );
          categoriesActivated.push(fullPath);
          parentId = activated.id;
        } else {
          if (!categoriesReused.includes(fullPath))
            categoriesReused.push(fullPath);
          parentId = existing.id;
        }
        continue;
      }
      const siblings = categories.filter(
        (category) => category.parentId === parentId
      );
      const created = await categoryService.createCategory(
        {
          name,
          parentId,
          displayOrder:
            Math.max(-1, ...siblings.map((item) => item.displayOrder)) + 1,
        },
        actor.id
      );
      categoriesCreated.push(fullPath);
      parentId = created.id;
    }
  }
  console.log(
    JSON.stringify(
      {
        database: identity.database,
        role: identity.role,
        actorUsername: actor.username,
        brandsCreated,
        brandsActivated,
        brandsReused,
        categoriesCreated,
        categoriesActivated,
        categoriesReused,
      },
      null,
      2
    )
  );
} finally {
  await pool.end();
}
