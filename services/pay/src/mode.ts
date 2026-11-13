/*
 * Which gateway environment this Pay deployment serves (ADR-112). Live is never the default: it needs
 * PAY_ENVIRONMENT=live, and a process started with NODE_ENV=production must say so, so a forgotten
 * variable stops the start instead of leaving a production Pay on sandbox or a dev Pay on live money.
 */
export function payMode(env: Record<string, string | undefined> = process.env): "sandbox" | "live" {
  const value = env.PAY_ENVIRONMENT?.trim();
  if (value && value !== "sandbox" && value !== "live") throw new Error(`PAY_ENVIRONMENT must be "sandbox" or "live", got "${value}"`);
  if (env.NODE_ENV === "production" && value !== "live") throw new Error("Servana Pay in production needs PAY_ENVIRONMENT=live (it never starts on sandbox there)");
  return value === "live" ? "live" : "sandbox";
}
