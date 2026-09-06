import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { ToastContext } from "../hooks/useToast.js";
import {
  mutationErrorToast,
  refreshWarningToast,
  successToast,
  validationToast,
} from "../utils/mutationFeedback.js";
import { isVersionConflict } from "../services/api.js";
import * as contentApi from "../services/adminContentApi.js";

const HOMEPAGE_FALLBACK = Object.freeze({
  kicker: "AUTHENTIC BEAUTY, CURATED IN LEBANON",
  heading: "COSMIC BEAUTY",
  supportingText: "Makeup • Skincare • Haircare • Supplements • Body Care",
  ctaLabel: "SHOP NOW",
  ctaPath: "/shop",
  heroImage: null,
  version: 0,
  updatedAt: null,
});
const ABOUT_FALLBACK = Object.freeze({
  heading: "About Cosmic Beauty",
  body: "Our story is coming soon.",
  image: null,
  version: 0,
  updatedAt: null,
});
const POLICY_DEFINITIONS = Object.freeze([
  ["delivery", "Delivery Policy"],
  ["cancellation-refund", "Cancellation and Refund Policy"],
  ["privacy", "Privacy Policy"],
  ["terms", "Terms and Conditions"],
]);
const CTA_OPTIONS = ["/", "/shop", "/about", "/track-order"];
const TABS = ["homepage", "about", "policies"];
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

function editableHomepage(value) {
  return {
    kicker: value.kicker ?? "",
    heading: value.heading,
    supportingText: value.supportingText ?? "",
    ctaLabel: value.ctaLabel,
    ctaPath: value.ctaPath,
  };
}

function editableAbout(value) {
  return { heading: value.heading, body: value.body };
}

function policyDefaults() {
  return Object.fromEntries(
    POLICY_DEFINITIONS.map(([slug, title]) => [
      slug,
      {
        draft: { title, body: "" },
        baseline: { title, body: "" },
        current: null,
        versions: [],
        historical: null,
      },
    ])
  );
}

function same(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function DateStatus({ version, updatedAt }) {
  return (
    <p className="content-editor-status">
      {version ? <>Current version: {version}</> : <>Not published</>}
      {updatedAt ? (
        <>
          {" · Last saved "}
          <time dateTime={updatedAt}>
            {new Date(updatedAt).toLocaleString()}
          </time>
        </>
      ) : null}
    </p>
  );
}

function TextField({
  id,
  label,
  value,
  onChange,
  maximum,
  required = false,
  multiline = false,
}) {
  const [showInvalid, setShowInvalid] = useState(false);
  const countId = `${id}-count`;
  const errorId = `${id}-error`;
  const invalid = showInvalid && required && !value.trim();
  const Control = multiline ? "textarea" : "input";
  return (
    <label className="content-field" htmlFor={id}>
      <span>
        {label}
        {required ? " (required)" : " (optional)"}
      </span>
      <Control
        id={id}
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
          if (showInvalid && event.target.value.trim()) setShowInvalid(false);
        }}
        onInvalid={() => setShowInvalid(true)}
        required={required}
        maxLength={maximum}
        aria-invalid={invalid ? "true" : undefined}
        aria-describedby={`${countId}${invalid ? ` ${errorId}` : ""}`}
        rows={multiline ? 8 : undefined}
      />
      <small id={countId}>
        {value.length} / {maximum} characters
      </small>
      {invalid ? (
        <small id={errorId} className="form-error">
          This field is required.
        </small>
      ) : null}
    </label>
  );
}

function ImageEditor({
  target,
  label,
  current,
  version,
  disabled = false,
  onSaved,
  onConflict,
}) {
  /* The image operations persist on their own, so this child raises their
     feedback -- with the sole exception of a version conflict, which is
     handed up through onConflict and toasted once by the page. */
  const toast = useContext(ToastContext);
  const showToast = (options) =>
    toast?.showToast?.({
      key: `content:${target}:image`,
      announce: false,
      ...options,
    });
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState("");
  const [decorative, setDecorative] = useState(current?.altText === "");
  const [altText, setAltText] = useState(current?.altText ?? "");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const alertRef = useRef(null);
  const fileRef = useRef(null);
  const imageErrorId = `${target}-image-error`;
  const altHelpId = `${target}-alt-help`;
  const decorativeStatusId = `${target}-decorative-status`;

  useEffect(() => {
    return () => {
      if (preview) URL.revokeObjectURL(preview);
    };
  }, [preview]);

  function choose(event) {
    const selected = event.target.files?.[0] ?? null;
    setError("");
    if (
      selected &&
      (!IMAGE_TYPES.has(selected.type) || selected.size > MAX_IMAGE_BYTES)
    ) {
      setFile(null);
      setPreview("");
      event.target.value = "";
      setError("Choose a JPEG, PNG, or WebP image no larger than 3 MiB.");
      showToast({
        tone: "warning",
        message: `Couldn't use that file for the ${label.toLowerCase()}. Choose a JPEG, PNG, or WebP under 3 MiB.`,
      });
      requestAnimationFrame(() => alertRef.current?.focus());
      return;
    }
    setFile(selected);
    setPreview(selected ? URL.createObjectURL(selected) : "");
  }

  async function upload() {
    if (!file) {
      setError("Choose an image first.");
      showToast(validationToast(`save the ${label.toLowerCase()}`));
      requestAnimationFrame(() => alertRef.current?.focus());
      return;
    }
    if (!decorative && !altText.trim()) {
      setError("Describe meaningful images, or mark the image decorative.");
      showToast(validationToast(`save the ${label.toLowerCase()}`));
      requestAnimationFrame(() => alertRef.current?.focus());
      return;
    }
    if (
      !window.confirm(
        `${current ? "Replace" : "Upload"} the ${label.toLowerCase()}?`
      )
    )
      return;
    setPending(true);
    setError("");
    try {
      const result = await contentApi.uploadContentImage(target, {
        file,
        altText: decorative ? "" : altText,
        expectedVersion: version,
      });
      onSaved(result, current ? "replaced" : "uploaded");
      setFile(null);
      setPreview("");
    } catch (requestError) {
      if (isVersionConflict(requestError)) onConflict();
      else {
        setError(requestError.message);
        showToast(
          mutationErrorToast(
            `${current ? "replace" : "upload"} the ${label.toLowerCase()}`,
            requestError
          )
        );
        requestAnimationFrame(() => alertRef.current?.focus());
      }
    } finally {
      setPending(false);
    }
  }

  async function remove() {
    if (!window.confirm(`Remove the ${label.toLowerCase()}?`)) return;
    setPending(true);
    setError("");
    try {
      onSaved(await contentApi.removeContentImage(target, version), "removed");
      requestAnimationFrame(() => fileRef.current?.focus());
    } catch (requestError) {
      if (isVersionConflict(requestError)) onConflict();
      else {
        setError(requestError.message);
        showToast(
          mutationErrorToast(`remove the ${label.toLowerCase()}`, requestError)
        );
        requestAnimationFrame(() => alertRef.current?.focus());
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <fieldset
      className="content-image-editor"
      disabled={!version || pending || disabled}
      aria-busy={pending}
    >
      <legend>{label}</legend>
      {!version ? <p>Save this section before adding an image.</p> : null}
      {error ? (
        <p
          id={imageErrorId}
          ref={alertRef}
          tabIndex="-1"
          className="form-error"
          role="alert"
        >
          {error}
        </p>
      ) : null}
      {preview || current ? (
        <img
          className={
            target === "homepage"
              ? "content-image-preview content-image-preview-hero"
              : "content-image-preview"
          }
          src={preview || contentApiUrl(current.id, "thumbnail", version)}
          alt={decorative ? "" : altText}
        />
      ) : null}
      <label className="content-field">
        <span>JPEG, PNG, or WebP (maximum 3 MiB)</span>
        <input
          ref={fileRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          onChange={choose}
          aria-invalid={error && !file ? "true" : undefined}
          aria-describedby={error ? imageErrorId : undefined}
        />
      </label>
      <label className="content-check">
        <input
          type="checkbox"
          checked={decorative}
          onChange={(event) => {
            setDecorative(event.target.checked);
            if (event.target.checked) setAltText("");
          }}
        />
        Decorative image (assistive technology can ignore it)
      </label>
      <small id={decorativeStatusId} role="status" aria-live="polite">
        {decorative
          ? "Alternative text is disabled because the image is decorative."
          : "Alternative text is enabled and required for this meaningful image."}
      </small>
      <label className="content-field">
        <span>
          Alternative text{" "}
          {decorative
            ? "(disabled for decorative image)"
            : "(required for meaningful image)"}
        </span>
        <input
          id={`${target}-alt-text`}
          value={altText}
          onChange={(event) => setAltText(event.target.value)}
          disabled={decorative || !version || pending}
          required={!decorative}
          maxLength="300"
          aria-invalid={
            error && !decorative && !altText.trim() ? "true" : undefined
          }
          aria-describedby={`${altHelpId} ${decorativeStatusId}${error ? ` ${imageErrorId}` : ""}`}
        />
        <small id={altHelpId}>
          Briefly describe the image’s purpose, not its filename.
        </small>
      </label>
      <div className="button-row">
        <button
          type="button"
          disabled={!file || pending}
          onClick={() => void upload()}
        >
          {pending ? "Working…" : current ? "Replace image" : "Upload image"}
        </button>
        {current ? (
          <button
            type="button"
            className="danger"
            disabled={pending}
            onClick={() => void remove()}
          >
            Remove image
          </button>
        ) : null}
      </div>
    </fieldset>
  );
}

function contentApiUrl(imageId, rendition, version) {
  return `${import.meta.env.VITE_API_URL}/api/storefront/content/images/${imageId}/${rendition}?v=${version}`;
}

export default function AdminWebsiteContentPage() {
  const [activeTab, setActiveTab] = useState("homepage");
  const [homepage, setHomepage] = useState(editableHomepage(HOMEPAGE_FALLBACK));
  const [homepageBaseline, setHomepageBaseline] = useState(
    editableHomepage(HOMEPAGE_FALLBACK)
  );
  const [homepageMeta, setHomepageMeta] = useState(HOMEPAGE_FALLBACK);
  const [about, setAbout] = useState(editableAbout(ABOUT_FALLBACK));
  const [aboutBaseline, setAboutBaseline] = useState(
    editableAbout(ABOUT_FALLBACK)
  );
  const [aboutMeta, setAboutMeta] = useState(ABOUT_FALLBACK);
  const [policies, setPolicies] = useState(policyDefaults);
  const [policySlug, setPolicySlug] = useState("delivery");
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(null);
  /* The success line and the error line are both live regions here, so every
     toast on this page is announce:false: the same sentence, made visible
     rather than said twice. */
  const toast = useContext(ToastContext);
  const showToast = (options) =>
    toast?.showToast?.({ announce: false, ...options });
  const errorRef = useRef(null);
  const conflictRef = useRef(null);
  const tabsRef = useRef([]);

  const dirty = useMemo(
    () =>
      !same(homepage, homepageBaseline) ||
      !same(about, aboutBaseline) ||
      Object.values(policies).some(
        (policy) => !same(policy.draft, policy.baseline)
      ),
    [homepage, homepageBaseline, about, aboutBaseline, policies]
  );

  useEffect(() => {
    const beforeUnload = (event) => {
      if (!dirty) return;
      event.preventDefault();
      event.returnValue = "";
    };
    const guardLink = (event) => {
      const link = event.target.closest?.("a[href]");
      if (
        dirty &&
        link &&
        !window.confirm(
          "Leave this page and discard unsaved Website Content changes?"
        )
      ) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("click", guardLink, true);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("click", guardLink, true);
    };
  }, [dirty]);

  useEffect(() => {
    let active = true;
    Promise.all([
      contentApi.getHomepage(),
      contentApi.getAbout(),
      ...POLICY_DEFINITIONS.map(([slug]) => contentApi.getPolicy(slug)),
    ]).then(
      ([homeResult, aboutResult, ...policyResults]) => {
        if (!active) return;
        const home = homeResult.homepage ?? HOMEPAGE_FALLBACK;
        const aboutValue = aboutResult.about ?? ABOUT_FALLBACK;
        setHomepage(editableHomepage(home));
        setHomepageBaseline(editableHomepage(home));
        setHomepageMeta(home);
        setAbout(editableAbout(aboutValue));
        setAboutBaseline(editableAbout(aboutValue));
        setAboutMeta(aboutValue);
        setPolicies(
          Object.fromEntries(
            POLICY_DEFINITIONS.map(([slug, defaultTitle], index) => {
              const result = policyResults[index];
              const current = result.current;
              const draft = {
                title: current?.title ?? defaultTitle,
                body: current?.body ?? "",
              };
              return [
                slug,
                {
                  draft,
                  baseline: draft,
                  current,
                  versions: result.versions,
                  historical: null,
                },
              ];
            })
          )
        );
        setLoading(false);
      },
      (requestError) => {
        if (!active) return;
        setError(requestError.message);
        setLoading(false);
      }
    );
    return () => {
      active = false;
    };
  }, []);

  /* The two failure funnels for the page. `action` reads after "Couldn't".
     Neither changes the existing focus move or the inline copy: the toast is
     purely the glanceable summary of what they already say. */
  function showError(requestError, action, key) {
    setError(requestError.message);
    showToast(mutationErrorToast(action, requestError, { key }));
    requestAnimationFrame(() => errorRef.current?.focus());
  }

  /* Success funnel: one terminal toast per saved section, matching the
     status line exactly. */
  function report(text, key) {
    setMessage(text);
    showToast(successToast(text, { key }));
  }

  async function saveSection(section, event) {
    event.preventDefault();
    if (!event.currentTarget.reportValidity()) return;
    setPending(section);
    setMessage("");
    setError("");
    try {
      if (section === "homepage") {
        const result = await contentApi.saveHomepage({
          ...homepage,
          expectedVersion: homepageMeta.version,
        });
        setHomepageMeta(result.homepage);
        setHomepage(editableHomepage(result.homepage));
        setHomepageBaseline(editableHomepage(result.homepage));
      } else {
        const result = await contentApi.saveAbout({
          ...about,
          expectedVersion: aboutMeta.version,
        });
        setAboutMeta(result.about);
        setAbout(editableAbout(result.about));
        setAboutBaseline(editableAbout(result.about));
      }
      report(
        `${section === "homepage" ? "Homepage" : "About"} content saved.`,
        `content:${section}:save`
      );
    } catch (requestError) {
      if (isVersionConflict(requestError)) openConflict(section);
      else
        showError(
          requestError,
          `save the ${section === "homepage" ? "Homepage" : "About"} content`,
          `content:${section}:save`
        );
    } finally {
      setPending("");
    }
  }

  async function publish(event) {
    event.preventDefault();
    if (!event.currentTarget.reportValidity()) return;
    const selected = policies[policySlug];
    setPending("policy");
    setMessage("");
    setError("");
    try {
      const result = await contentApi.publishPolicy(policySlug, {
        ...selected.draft,
        expectedVersion: selected.current?.version ?? 0,
      });
      const key = `content:${policySlug}:publish`;
      const published = `${result.policy.title} version ${result.policy.version} published.`;
      /* The version-list reload is already part of this flow, but it happens
         after the policy is published and cannot be undone. It used to sit
         inside the same try, so a failed reload surfaced as a flat error on
         a policy that had in fact gone live. It is now separated, and its
         failure downgrades the outcome to a warning instead of denying it. */
      let refreshed = null;
      try {
        refreshed = await contentApi.getPolicy(policySlug);
      } catch {
        refreshed = null;
      }
      setPolicies((value) => ({
        ...value,
        [policySlug]: {
          ...value[policySlug],
          current: result.policy,
          ...(refreshed ? { versions: refreshed.versions } : {}),
          baseline: value[policySlug].draft,
        },
      }));
      if (refreshed) report(published, key);
      else {
        setMessage(published);
        showToast(refreshWarningToast(published, { key }));
      }
    } catch (requestError) {
      if (isVersionConflict(requestError)) openConflict("policy");
      else
        showError(
          requestError,
          `publish the ${selected.current?.title ?? "policy"}`,
          `content:${policySlug}:publish`
        );
    } finally {
      setPending("");
    }
  }

  /* Every conflict on this page arrives here -- from a section save, a
     publish, or an image operation handed up by ImageEditor -- so this is
     the one place it is toasted. */
  function openConflict(section) {
    setConflict({ section, latest: null });
    showToast({
      tone: "warning",
      message:
        "Newer saved content is available. Your draft is untouched — refresh the snapshot and compare before saving again.",
      key: `content:${section}:conflict`,
    });
    requestAnimationFrame(() => conflictRef.current?.focus());
  }

  async function refreshConflict() {
    try {
      const latest =
        conflict.section === "homepage"
          ? (await contentApi.getHomepage()).homepage
          : conflict.section === "about"
            ? (await contentApi.getAbout()).about
            : (await contentApi.getPolicy(policySlug)).current;
      setConflict((value) => ({ ...value, latest }));
    } catch (requestError) {
      showError(
        requestError,
        "refresh the saved snapshot",
        "content:conflict:refresh"
      );
    }
  }

  function useLatest() {
    const latest = conflict.latest;
    if (conflict.section === "homepage") {
      const value = editableHomepage(latest ?? HOMEPAGE_FALLBACK);
      setHomepage(value);
      setHomepageBaseline(value);
      setHomepageMeta(latest ?? HOMEPAGE_FALLBACK);
    } else if (conflict.section === "about") {
      const value = editableAbout(latest ?? ABOUT_FALLBACK);
      setAbout(value);
      setAboutBaseline(value);
      setAboutMeta(latest ?? ABOUT_FALLBACK);
    } else {
      const [, defaultTitle] = POLICY_DEFINITIONS.find(
        ([slug]) => slug === policySlug
      );
      const draft = {
        title: latest?.title ?? defaultTitle,
        body: latest?.body ?? "",
      };
      setPolicies((value) => ({
        ...value,
        [policySlug]: {
          ...value[policySlug],
          current: latest,
          draft,
          baseline: draft,
        },
      }));
    }
    setConflict(null);
  }

  function updatePolicy(field, value) {
    setPolicies((all) => ({
      ...all,
      [policySlug]: {
        ...all[policySlug],
        draft: { ...all[policySlug].draft, [field]: value },
      },
    }));
  }

  async function showHistorical(version) {
    if (!version) {
      setPolicies((all) => ({
        ...all,
        [policySlug]: { ...all[policySlug], historical: null },
      }));
      return;
    }
    try {
      const result = await contentApi.getPolicyVersion(
        policySlug,
        Number(version)
      );
      setPolicies((all) => ({
        ...all,
        [policySlug]: { ...all[policySlug], historical: result.policy },
      }));
    } catch (requestError) {
      showError(requestError, "load that version", "content:history:load");
    }
  }

  function imageSaved(section, result, outcome = "saved") {
    if (section === "homepage")
      setHomepageMeta((value) => ({
        ...value,
        ...result,
        heroImage: result.image,
      }));
    else
      setAboutMeta((value) => ({ ...value, ...result, image: result.image }));
    report(`Content image ${outcome}.`, `content:${section}:image`);
  }

  const selectedPolicy = policies[policySlug];
  return (
    <section
      className="panel content-editor"
      aria-busy={loading || Boolean(pending)}
    >
      <div className="content-editor-heading">
        <div>
          <h2>Website Content</h2>
          <p>Manage storefront copy and editorial images as plain text.</p>
        </div>
        {dirty ? <span className="content-dirty">Unsaved changes</span> : null}
      </div>
      {loading ? (
        <p role="status" aria-live="polite">
          Loading Website Content…
        </p>
      ) : null}
      <p
        className="success-message"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {message}
      </p>
      {error ? (
        <p ref={errorRef} tabIndex="-1" className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      {conflict ? (
        <section
          ref={conflictRef}
          tabIndex="-1"
          className="content-conflict"
          role="alert"
          aria-live="assertive"
        >
          <h3>Newer saved content is available</h3>
          <p>
            Your local draft is still here. Refresh the saved snapshot to
            compare; nothing will merge or retry automatically.
          </p>
          <div className="button-row">
            <button type="button" onClick={() => void refreshConflict()}>
              Refresh latest saved content
            </button>
            {conflict.latest !== null ? (
              <button type="button" className="secondary" onClick={useLatest}>
                Use latest saved content
              </button>
            ) : null}
          </div>
          {conflict.latest ? (
            <pre className="content-latest" aria-label="Latest saved content">
              {JSON.stringify(conflict.latest, null, 2)}
            </pre>
          ) : null}
        </section>
      ) : null}
      <div
        className="content-tabs"
        role="tablist"
        aria-label="Website Content sections"
      >
        {TABS.map((tab, index) => (
          <button
            key={tab}
            ref={(node) => {
              tabsRef.current[index] = node;
            }}
            role="tab"
            id={`content-tab-${tab}`}
            aria-controls={`content-panel-${tab}`}
            aria-selected={activeTab === tab}
            tabIndex={activeTab === tab ? 0 : -1}
            onClick={() => setActiveTab(tab)}
            onKeyDown={(event) => {
              let next = null;
              if (event.key === "ArrowRight") next = (index + 1) % TABS.length;
              if (event.key === "ArrowLeft")
                next = (index - 1 + TABS.length) % TABS.length;
              if (event.key === "Home") next = 0;
              if (event.key === "End") next = TABS.length - 1;
              if (next !== null) {
                event.preventDefault();
                setActiveTab(TABS[next]);
                tabsRef.current[next]?.focus();
              }
            }}
          >
            {tab[0].toUpperCase() + tab.slice(1)}
          </button>
        ))}
      </div>

      <section
        id="content-panel-homepage"
        role="tabpanel"
        aria-labelledby="content-tab-homepage"
        hidden={activeTab !== "homepage"}
      >
        <DateStatus
          version={homepageMeta.version}
          updatedAt={homepageMeta.updatedAt}
        />
        <form
          className="stack-form content-form"
          onSubmit={(event) => void saveSection("homepage", event)}
        >
          <TextField
            id="homepage-kicker"
            label="Kicker"
            value={homepage.kicker}
            onChange={(value) => setHomepage({ ...homepage, kicker: value })}
            maximum={120}
          />
          <TextField
            id="homepage-heading"
            label="Heading"
            value={homepage.heading}
            onChange={(value) => setHomepage({ ...homepage, heading: value })}
            maximum={120}
            required
          />
          <TextField
            id="homepage-supporting"
            label="Supporting text"
            value={homepage.supportingText}
            onChange={(value) =>
              setHomepage({ ...homepage, supportingText: value })
            }
            maximum={300}
            multiline
          />
          <TextField
            id="homepage-cta-label"
            label="CTA label"
            value={homepage.ctaLabel}
            onChange={(value) => setHomepage({ ...homepage, ctaLabel: value })}
            maximum={40}
            required
          />
          <label className="content-field" htmlFor="homepage-cta-path">
            <span>CTA destination (required)</span>
            <select
              id="homepage-cta-path"
              value={homepage.ctaPath}
              onChange={(event) =>
                setHomepage({ ...homepage, ctaPath: event.target.value })
              }
            >
              {CTA_OPTIONS.map((path) => (
                <option key={path}>{path}</option>
              ))}
            </select>
          </label>
          <button
            type="submit"
            disabled={pending === "homepage" || Boolean(conflict)}
          >
            {pending === "homepage" ? "Saving…" : "Save Homepage"}
          </button>
        </form>
        <ImageEditor
          target="homepage"
          label="Homepage hero image"
          current={homepageMeta.heroImage}
          version={homepageMeta.version}
          disabled={Boolean(conflict)}
          onSaved={(result, outcome) => imageSaved("homepage", result, outcome)}
          onConflict={() => openConflict("homepage")}
        />
      </section>

      <section
        id="content-panel-about"
        role="tabpanel"
        aria-labelledby="content-tab-about"
        hidden={activeTab !== "about"}
      >
        <DateStatus
          version={aboutMeta.version}
          updatedAt={aboutMeta.updatedAt}
        />
        <form
          className="stack-form content-form"
          onSubmit={(event) => void saveSection("about", event)}
        >
          <TextField
            id="about-heading"
            label="Heading"
            value={about.heading}
            onChange={(value) => setAbout({ ...about, heading: value })}
            maximum={120}
            required
          />
          <TextField
            id="about-body"
            label="Body"
            value={about.body}
            onChange={(value) => setAbout({ ...about, body: value })}
            maximum={8000}
            required
            multiline
          />
          <button
            type="submit"
            disabled={pending === "about" || Boolean(conflict)}
          >
            {pending === "about" ? "Saving…" : "Save About"}
          </button>
        </form>
        <ImageEditor
          target="about"
          label="About image"
          current={aboutMeta.image}
          version={aboutMeta.version}
          disabled={Boolean(conflict)}
          onSaved={(result, outcome) => imageSaved("about", result, outcome)}
          onConflict={() => openConflict("about")}
        />
      </section>

      <section
        id="content-panel-policies"
        role="tabpanel"
        aria-labelledby="content-tab-policies"
        hidden={activeTab !== "policies"}
      >
        <div className="content-policy-layout">
          <nav aria-label="Policies" className="content-policy-nav">
            {POLICY_DEFINITIONS.map(([slug, title]) => (
              <button
                type="button"
                key={slug}
                aria-current={slug === policySlug ? "page" : undefined}
                onClick={() => setPolicySlug(slug)}
              >
                {title}
                {!same(policies[slug].draft, policies[slug].baseline)
                  ? " •"
                  : ""}
              </button>
            ))}
          </nav>
          <div>
            <DateStatus
              version={selectedPolicy.current?.version ?? 0}
              updatedAt={selectedPolicy.current?.createdAt}
            />
            <p>
              <strong>Draft for next version</strong>
            </p>
            <form
              className="stack-form content-form"
              onSubmit={(event) => void publish(event)}
            >
              <TextField
                id={`policy-${policySlug}-title`}
                label="Title"
                value={selectedPolicy.draft.title}
                onChange={(value) => updatePolicy("title", value)}
                maximum={120}
                required
              />
              <TextField
                id={`policy-${policySlug}-body`}
                label="Body"
                value={selectedPolicy.draft.body}
                onChange={(value) => updatePolicy("body", value)}
                maximum={40000}
                required
                multiline
              />
              <button
                type="submit"
                disabled={pending === "policy" || Boolean(conflict)}
              >
                {pending === "policy" ? "Publishing…" : "Publish new version"}
              </button>
            </form>
            <section
              className="content-history"
              aria-labelledby="policy-history-heading"
            >
              <h3 id="policy-history-heading">Version history — read only</h3>
              <label className="content-field">
                <span>Historical version</span>
                <select
                  value={selectedPolicy.historical?.version ?? ""}
                  onChange={(event) => void showHistorical(event.target.value)}
                >
                  <option value="">Select a version</option>
                  {selectedPolicy.versions.map((item) => (
                    <option key={item.version} value={item.version}>
                      Version {item.version} — {item.title}
                    </option>
                  ))}
                </select>
              </label>
              {selectedPolicy.historical ? (
                <article className="content-history-article">
                  <h4>{selectedPolicy.historical.title}</h4>
                  <p>
                    <time dateTime={selectedPolicy.historical.createdAt}>
                      {new Date(
                        selectedPolicy.historical.createdAt
                      ).toLocaleString()}
                    </time>{" "}
                    · Published versions are immutable.
                  </p>
                  <div className="plain-text-content">
                    {selectedPolicy.historical.body}
                  </div>
                </article>
              ) : null}
            </section>
          </div>
        </div>
      </section>
    </section>
  );
}
