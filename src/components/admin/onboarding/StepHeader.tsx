import { ChevronLeft } from "lucide-react";
import Link from "next/link";

/** The top of an onboarding step (artboards on-2 to on-4): back, progress bar and "n dari 4". */
export function StepHeader({ step, backHref, backLabel }: { step: number; backHref?: string; backLabel?: string }) {
  const total = 4;
  return (
    <div className="onb-progress">
      {backHref ? (
        <Link href={backHref} className="onb-back" aria-label={backLabel ?? "Kembali"}>
          <ChevronLeft size={22} aria-hidden="true" />
        </Link>
      ) : (
        <span className="onb-back" aria-hidden="true" />
      )}
      <div
        className="onb-bar"
        role="progressbar"
        aria-label="Langkah pendaftaran"
        aria-valuemin={1}
        aria-valuemax={total}
        aria-valuenow={step}
        aria-valuetext={`Langkah ${step} dari ${total}`}
      >
        <span style={{ width: `${(step / total) * 100}%` }} />
      </div>
      <span className="onb-step">
        {step} dari {total}
      </span>
    </div>
  );
}
