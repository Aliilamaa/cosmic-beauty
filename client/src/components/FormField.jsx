export default function FormField({ label, error, errorId, children }) {
  return (
    <label className="form-field">
      <span>{label}</span>
      {children}
      {error ? (
        <small id={errorId} className="field-error">
          {error}
        </small>
      ) : null}
    </label>
  );
}
