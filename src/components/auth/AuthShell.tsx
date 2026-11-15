import type { ReactNode } from "react";
import { ServanaLogo } from "@/components/brand/ServanaLogo";
import "./auth.css";

/**
 * The frame of every sign-in page: a sea panel with three drifting waves and a form card. On a phone the
 * card slides up over the waves; on a laptop the two sit side by side. "admin" is for Servana Admin
 * (darker panel, INTERNAL badge). Motion is CSS only and stops under prefers-reduced-motion.
 */
export function AuthShell({ variant = "studio", labelledBy, children }: { variant?: "studio" | "admin"; labelledBy: string; children: ReactNode }) {
  const admin = variant === "admin";
  return (
    <main className="auth-shell" data-variant={variant}>
      <div className="auth-sea">
        <div className="auth-glow" aria-hidden="true" />
        <div className="auth-brand">
          <span className="auth-logo">
            <ServanaLogo kind="lambang" height={28} />
          </span>
          <span>Servana {admin ? "Admin" : "Studio"}</span>
          {admin ? <span className="auth-badge">INTERNAL</span> : null}
        </div>
        <p className="auth-tag">{admin ? "Kelola platform Servana." : "Atur menu dan cabang dari satu tempat."}</p>
        <div className="auth-waves" aria-hidden="true">
          {(["w1", "w2", "w3"] as const).map((layer) => (
            <div key={layer} className={`auth-wave auth-${layer}`}>
              <svg viewBox="0 0 1440 140" preserveAspectRatio="none" focusable="false">
                <path d="M0 70 C 120 14, 240 14, 360 70 S 600 126, 720 70 C 840 14, 960 14, 1080 70 S 1320 126, 1440 70 V 140 H 0 Z" />
              </svg>
            </div>
          ))}
        </div>
      </div>
      <section className="auth-panel" aria-labelledby={labelledBy}>
        {children}
      </section>
    </main>
  );
}
