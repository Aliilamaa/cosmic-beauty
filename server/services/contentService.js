import { createId } from "../utils/authTokens.js";
import { AppError } from "../utils/appError.js";
import {
  CONTENT_POLICY_SLUGS,
  validateAbout,
  validateHomepage,
  validatePolicy,
  validatePolicySlug,
} from "../utils/contentValidation.js";
import { recordAudit } from "./auditService.js";

function contentConflict() {
  return new AppError(
    409,
    "Website Content changed after it was loaded",
    "CONTENT_CONFLICT"
  );
}

function imageView(id, altText) {
  return id ? { id, altText } : null;
}

function homepageView(row) {
  if (!row) return null;
  return {
    kicker: row.kicker,
    heading: row.heading,
    supportingText: row.supporting_text,
    ctaLabel: row.cta_label,
    ctaPath: row.cta_path,
    heroImage: imageView(row.hero_image_id, row.hero_image_alt_text),
    version: row.version,
    updatedAt: row.updated_at,
  };
}

function aboutView(row) {
  if (!row) return null;
  return {
    heading: row.heading,
    body: row.body,
    image: imageView(row.image_id, row.image_alt_text),
    version: row.version,
    updatedAt: row.updated_at,
  };
}

function policyView(row) {
  if (!row) return null;
  return {
    slug: row.slug,
    version: row.version,
    title: row.title,
    body: row.body,
    createdAt: row.created_at,
  };
}

const HOMEPAGE_SELECT = `SELECT page.*,image.alt_text hero_image_alt_text
  FROM content_homepage page LEFT JOIN content_images image ON image.id=page.hero_image_id
  WHERE page.id=1`;
const ABOUT_SELECT = `SELECT page.*,image.alt_text image_alt_text
  FROM content_about page LEFT JOIN content_images image ON image.id=page.image_id
  WHERE page.id=1`;

export function createContentService({ pool }) {
  async function getHomepage() {
    const result = await pool.query(HOMEPAGE_SELECT);
    return homepageView(result.rows[0]);
  }

  async function saveHomepage(input, actorUserId) {
    const content = validateHomepage(input);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      let result;
      if (content.expectedVersion === 0) {
        result = await client.query(
          `INSERT INTO content_homepage
            (id,kicker,heading,supporting_text,cta_label,cta_path,version,updated_by_user_id)
           VALUES(1,$1,$2,$3,$4,$5,1,$6)
           ON CONFLICT(id) DO NOTHING RETURNING *`,
          [
            content.kicker,
            content.heading,
            content.supportingText,
            content.ctaLabel,
            content.ctaPath,
            actorUserId,
          ]
        );
      } else {
        result = await client.query(
          `UPDATE content_homepage SET kicker=$1,heading=$2,supporting_text=$3,
             cta_label=$4,cta_path=$5,version=version+1,updated_at=now(),updated_by_user_id=$6
           WHERE id=1 AND version=$7 RETURNING *`,
          [
            content.kicker,
            content.heading,
            content.supportingText,
            content.ctaLabel,
            content.ctaPath,
            actorUserId,
            content.expectedVersion,
          ]
        );
      }
      if (!result.rowCount) throw contentConflict();
      await recordAudit(client, {
        actorUserId,
        action: "content.homepage_updated",
        targetType: "content_homepage",
        targetId: "1",
        metadata: {
          changedFields: [
            "kicker",
            "heading",
            "supportingText",
            "ctaLabel",
            "ctaPath",
          ],
        },
      });
      const viewResult = await client.query(HOMEPAGE_SELECT);
      await client.query("COMMIT");
      return homepageView(viewResult.rows[0]);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async function getAbout() {
    const result = await pool.query(ABOUT_SELECT);
    return aboutView(result.rows[0]);
  }

  async function saveAbout(input, actorUserId) {
    const content = validateAbout(input);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      let result;
      if (content.expectedVersion === 0) {
        result = await client.query(
          `INSERT INTO content_about(id,heading,body,version,updated_by_user_id)
           VALUES(1,$1,$2,1,$3) ON CONFLICT(id) DO NOTHING RETURNING *`,
          [content.heading, content.body, actorUserId]
        );
      } else {
        result = await client.query(
          `UPDATE content_about SET heading=$1,body=$2,version=version+1,
             updated_at=now(),updated_by_user_id=$3
           WHERE id=1 AND version=$4 RETURNING *`,
          [content.heading, content.body, actorUserId, content.expectedVersion]
        );
      }
      if (!result.rowCount) throw contentConflict();
      await recordAudit(client, {
        actorUserId,
        action: "content.about_updated",
        targetType: "content_about",
        targetId: "1",
        metadata: { changedFields: ["heading", "body"] },
      });
      const viewResult = await client.query(ABOUT_SELECT);
      await client.query("COMMIT");
      return aboutView(viewResult.rows[0]);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async function listPolicies() {
    const result = await pool.query(
      `SELECT DISTINCT ON(slug) slug,version,title,created_at
       FROM content_policies ORDER BY slug,version DESC`
    );
    const currentBySlug = new Map(result.rows.map((row) => [row.slug, row]));
    return CONTENT_POLICY_SLUGS.map((slug) => {
      const row = currentBySlug.get(slug);
      return row
        ? {
            slug,
            published: true,
            version: row.version,
            title: row.title,
            createdAt: row.created_at,
          }
        : { slug, published: false, version: 0, title: null, createdAt: null };
    });
  }

  async function getPolicy(slug) {
    validatePolicySlug(slug);
    const result = await pool.query(
      `SELECT slug,version,title,body,created_at FROM content_policies
       WHERE slug=$1 ORDER BY version DESC LIMIT 1`,
      [slug]
    );
    if (!result.rowCount) return { current: null, versions: [] };
    const versions = await pool.query(
      `SELECT version,title,created_at FROM content_policies WHERE slug=$1 ORDER BY version DESC`,
      [slug]
    );
    return {
      current: policyView(result.rows[0]),
      versions: versions.rows.map((row) => ({
        version: row.version,
        title: row.title,
        createdAt: row.created_at,
      })),
    };
  }

  async function getPolicyVersion(slug, version) {
    validatePolicySlug(slug);
    if (!Number.isSafeInteger(version) || version < 1) {
      throw new AppError(
        404,
        "Policy version not found",
        "CONTENT_POLICY_VERSION_NOT_FOUND"
      );
    }
    const result = await pool.query(
      `SELECT slug,version,title,body,created_at FROM content_policies WHERE slug=$1 AND version=$2`,
      [slug, version]
    );
    if (!result.rowCount)
      throw new AppError(
        404,
        "Policy version not found",
        "CONTENT_POLICY_VERSION_NOT_FOUND"
      );
    return policyView(result.rows[0]);
  }

  async function publishPolicy(slug, input, actorUserId) {
    validatePolicySlug(slug);
    const content = validatePolicy(input);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const current = await client.query(
        "SELECT version FROM content_policies WHERE slug=$1 ORDER BY version DESC LIMIT 1 FOR UPDATE",
        [slug]
      );
      const currentVersion = current.rows[0]?.version ?? 0;
      if (currentVersion !== content.expectedVersion) throw contentConflict();
      const version = currentVersion + 1;
      const id = createId();
      const result = await client.query(
        `INSERT INTO content_policies(id,slug,version,title,body,created_by_user_id)
         VALUES($1,$2,$3,$4,$5,$6) RETURNING slug,version,title,body,created_at`,
        [id, slug, version, content.title, content.body, actorUserId]
      );
      await recordAudit(client, {
        actorUserId,
        action: "content.policy_version_created",
        targetType: "content_policy",
        targetId: id,
        metadata: { slug, version },
      });
      await client.query("COMMIT");
      return policyView(result.rows[0]);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      if (error?.code === "23505") throw contentConflict();
      throw error;
    } finally {
      client.release();
    }
  }

  async function getPublicAbout() {
    return getAbout();
  }

  async function getPublicPolicy(slug, version) {
    validatePolicySlug(slug);
    if (version !== undefined) {
      if (typeof version !== "string" || !/^[1-9]\d*$/.test(version))
        throw new AppError(
          404,
          "Policy version not found",
          "CONTENT_POLICY_VERSION_NOT_FOUND"
        );
      return getPolicyVersion(slug, Number(version));
    }
    const result = await pool.query(
      `SELECT slug,version,title,body,created_at FROM content_policies
       WHERE slug=$1 ORDER BY version DESC LIMIT 1`,
      [slug]
    );
    if (!result.rowCount)
      throw new AppError(
        404,
        "Policy is not published",
        "CONTENT_POLICY_UNPUBLISHED"
      );
    return policyView(result.rows[0]);
  }

  // The footer needs only the published slugs, so pages that already fetch
  // their own payload can carry them without a second request. Deliberately
  // narrower than getPublicLandingContent: no homepage query, and the closed
  // slug allow-list still bounds the result.
  async function getPublishedPolicySlugs() {
    const result = await pool.query(
      "SELECT DISTINCT slug FROM content_policies"
    );
    const published = new Set(result.rows.map((row) => row.slug));
    return CONTENT_POLICY_SLUGS.filter((slug) => published.has(slug));
  }

  async function getPublicLandingContent() {
    const [homepageResult, policyResult] = await Promise.all([
      pool.query(HOMEPAGE_SELECT),
      pool.query("SELECT DISTINCT slug FROM content_policies"),
    ]);
    const published = new Set(policyResult.rows.map((row) => row.slug));
    return {
      homepage: homepageView(homepageResult.rows[0]),
      publishedPolicySlugs: CONTENT_POLICY_SLUGS.filter((slug) =>
        published.has(slug)
      ),
    };
  }

  return {
    getHomepage,
    saveHomepage,
    getAbout,
    saveAbout,
    listPolicies,
    getPolicy,
    getPolicyVersion,
    publishPolicy,
    getPublicAbout,
    getPublicPolicy,
    getPublicLandingContent,
    getPublishedPolicySlugs,
  };
}
