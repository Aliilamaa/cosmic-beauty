/* `required` paints a red asterisk after the label text. It is deliberately a
   class, not markup: React Testing Library builds a label's accessible name
   from every text node inside the <label>, nested spans included, so an
   appended "*" -- even one marked aria-hidden -- becomes part of the name and
   breaks getByLabelText("Name"). A CSS ::after has no text node, so the
   accessible name is untouched while the asterisk still renders. */
export default function FormField({
  label,
  error,
  errorId,
  required = false,
  children,
}) {
  return (
    <label className={`form-field${required ? " is-required" : ""}`}>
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
