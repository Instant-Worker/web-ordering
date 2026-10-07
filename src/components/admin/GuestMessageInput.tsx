"use client";

import { useEffect, useId, useRef, useState } from "react";
import { GUEST_MESSAGE_MAX, normalizeGuestMessage } from "@/lib/stores/guest-message";

/**
 * The optional note for guests on a pause or closure. HTML maxLength counts UTF-16 units, so an emoji
 * would count twice. This runs the server's own check (trim, characters counted as code points) and
 * blocks the submit when it fails; the server checks again and stays the authority.
 */
export function GuestMessageInput({ placeholder, className }: { placeholder: string; className?: string }) {
  const [length, setLength] = useState(0);
  const [problem, setProblem] = useState("");
  const counterId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  // A form that resets after saving (the closure form) empties the field without an input event.
  useEffect(() => {
    const form = inputRef.current?.form;
    if (!form) return;
    const onReset = () => {
      setLength(0);
      setProblem("");
      inputRef.current?.setCustomValidity("");
    };
    form.addEventListener("reset", onReset);
    return () => form.removeEventListener("reset", onReset);
  }, []);
  const over = problem !== "";
  return (
    <label className={className}>
      Pesan untuk tamu (opsional)
      <input
        ref={inputRef}
        name="message"
        placeholder={placeholder}
        aria-describedby={counterId}
        aria-invalid={over || undefined}
        onInput={(event) => {
          const input = event.currentTarget;
          const checked = normalizeGuestMessage(input.value);
          // The count is of the tidied text the server would save.
          setLength(checked.ok ? [...(checked.value ?? "")].length : [...input.value.trim()].length);
          setProblem(checked.ok ? "" : checked.error);
          input.setCustomValidity(checked.ok ? "" : checked.error);
        }}
      />
      <small id={counterId} className={over ? "admin-error" : "admin-muted"}>
        {problem || `${length}/${GUEST_MESSAGE_MAX} karakter`}
      </small>
    </label>
  );
}
