import "dotenv/config";
import { createPool } from "../config/db.js";
import { loadDatabaseConfig } from "../config/env.js";
import { createCatalogCategoryService } from "../services/catalogCategoryService.js";

const EXPECTED_DATABASE = "cosmic_beauty";
const EXPECTED_ROLE = "cosmic_beauty_app";
const CATEGORY_PATHS = [
  ["Makeup", "Lips"],
  ["Makeup", "Eyes"],
  ["Makeup", "Face"],
  ["Skincare", "Sunscreen"],
  ["Skincare", "Sets & Kits"],
  ["Skincare", "Exfoliators"],
  ["Skincare", "Cleansers"],
  ["Skincare", "Masks & Eye Patches"],
  ["Body Care", "Body Wash & Scrub"],
  ["Body Care", "Body Lotion"],
  ["Body Care", "Fragrance & Body Mist"],
  ["Haircare", "Treatments"],
  ["Makeup", "Tools & Accessories"],
  ["Makeup", "Lips", "Lip Balm & Tint"],
  ["Makeup", "Lips", "Lip Sets"],
  ["Makeup", "Lips", "Lip Liner"],
  ["Makeup", "Lips", "Lip Gloss & Oil"],
  ["Makeup", "Lips", "Lipstick"],
  ["Makeup", "Eyes", "Eyeshadow"],
  ["Makeup", "Face", "Blush"],
  ["Makeup", "Face", "Concealer & Corrector"],
  ["Makeup", "Face", "Powder & Highlighter"],
  ["Makeup", "Face", "Foundation"],
];

function normalized(value) {
  return value.trim().toLowerCase();
}

export async function remediateRealCatalogTaxonomy() {
  const config = loadDatabaseConfig();
  if (
    config.nodeEnvironment !== "development" ||
    config.database.database !== EXPECTED_DATABASE ||
    config.database.user !== EXPECTED_ROLE
  )
    throw new Error("Refusing taxonomy remediation outside development");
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

    const categoryService = createCatalogCategoryService({ pool });
    const categoriesCreated = [],
      categoriesAlreadyExisting = [],
      createdPaths = new Set();
    for (const segments of CATEGORY_PATHS) {
      let parentId = null;
      for (const [index, name] of segments.entries()) {
        const path = segments.slice(0, index + 1).join(" / ");
        const categories = await categoryService.listCategories();
        const current = categories.find(
          (category) =>
            category.parentId === parentId &&
            normalized(category.name) === normalized(name)
        );
        if (current) {
          if (!current.isActive)
            throw new Error(`Existing category '${path}' is inactive`);
          if (
            !createdPaths.has(path) &&
            !categoriesAlreadyExisting.includes(path)
          )
            categoriesAlreadyExisting.push(path);
          parentId = current.id;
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
        categoriesCreated.push(path);
        createdPaths.add(path);
        parentId = created.id;
      }
    }
    return {
      database: identity.database,
      role: identity.role,
      actorUsername: actor.username,
      categoriesCreated,
      categoriesAlreadyExisting,
    };
  } finally {
    await pool.end();
  }
}

remediateRealCatalogTaxonomy()
  .then((result) => console.log(JSON.stringify(result, null, 2)))
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
