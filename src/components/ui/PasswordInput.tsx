"use client";

import { Eye, EyeOff } from "lucide-react";
import { useState, type InputHTMLAttributes } from "react";
import "./password-input.css";

/**
 * The shared field for a password, a PIN or a secret key: an input with an eye button inside its right edge
 * that shows or hides what was typed. `autoComplete`, `name` and the other input props pass through
 * unchanged. `what` names the thing in the button's label ("Tampilkan PIN"). The button is a 44 px target
 * and reachable by keyboard. A form that wraps the input in a `<label>` should point `aria-labelledby` at the
 * label's own text, or the button's name becomes part of the field's name.
 */
export function PasswordInput({
  what = "kata sandi",
  className,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & { what?: string }) {
  const [shown, setShown] = useState(false);
  return (
    <span className="password-field">
      <input {...props} type={shown ? "text" : "password"} className={["password-input", className].filter(Boolean).join(" ")} spellCheck={false} autoCapitalize="off" autoCorrect="off" />
      <button
        type="button"
        className="password-toggle"
        aria-label={`${shown ? "Sembunyikan" : "Tampilkan"} ${what}`}
        aria-pressed={shown}
        disabled={props.disabled}
        onClick={() => setShown((value) => !value)}
      >
        {shown ? <EyeOff size={20} aria-hidden="true" /> : <Eye size={20} aria-hidden="true" />}
      </button>
    </span>
  );
}
