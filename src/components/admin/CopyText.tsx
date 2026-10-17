"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";

/** A read-only text with a copy button, for an address staff type or send to another device. */
export function CopyText({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="studio-invite-url">
      <input readOnly value={value} aria-label={label} onFocus={(event) => event.currentTarget.select()} />
      <button
        type="button"
        className="admin-button admin-button-quiet"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
          } catch {
            // No clipboard (an http page or a refused permission): the field is selectable instead.
            setCopied(false);
          }
        }}
      >
        {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />} {copied ? "Tersalin" : "Salin"}
      </button>
    </div>
  );
}
