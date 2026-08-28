import { useEffect, useRef, useState } from "react";
import {
  centsToDollars,
  dollarsToCents,
  dollarsToNonnegativeCents,
} from "../utils/catalogForm.js";

export default function CurrencyInput({
  value,
  optional = false,
  allowZero = false,
  onChange,
  label,
  disabled,
  describedBy,
  invalid: externalInvalid = false,
  errorKey,
}) {
  const inputRef = useRef(null),
    [text, setText] = useState(centsToDollars(value)),
    parse = allowZero ? dollarsToNonnegativeCents : dollarsToCents,
    parsedValue = text === "" && optional ? null : parse(text),
    invalid = parsedValue === null && !(optional && text === "");

  useEffect(() => {
    if (document.activeElement !== inputRef.current) {
      setText(centsToDollars(value));
    }
  }, [value]);

  return (
    <input
      ref={inputRef}
      aria-label={label}
      aria-describedby={describedBy}
      inputMode="decimal"
      min={allowZero ? "0" : "0.01"}
      required={!optional}
      aria-invalid={invalid || externalInvalid}
      data-error-key={errorKey}
      disabled={disabled}
      value={text}
      onChange={(event) => {
        const next = event.target.value,
          cents = next === "" && optional ? null : parse(next);
        setText(next);
        onChange(next !== "" && cents === null ? next : cents);
      }}
    />
  );
}
