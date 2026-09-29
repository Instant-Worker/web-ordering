/*
 * The browser side of a gateway payment page (Midtrans Snap, ADR-034). The script and client key come
 * from the merchant's settings (`tenant.onlinePayment`); the token comes from the server with the order.
 * Snap's callbacks only tell the page to look at the order's status: whether it is paid is decided by
 * the server, never here.
 */

interface SnapCallbacks {
  onSuccess?: () => void;
  onPending?: () => void;
  onError?: () => void;
  onClose?: () => void;
}

interface SnapApi {
  pay: (token: string, callbacks: SnapCallbacks) => void;
}

declare global {
  interface Window {
    snap?: SnapApi;
  }
}

const SCRIPT_ID = "servana-payment-snap";
let loading: Promise<SnapApi | null> | null = null;

/** Loads Snap once per page. Resolves to null when it cannot load (offline, blocked); the caller then uses the redirect link. */
export function loadSnap(scriptUrl: string, clientKey: string, timeoutMs = 10_000): Promise<SnapApi | null> {
  if (window.snap) return Promise.resolve(window.snap);
  if (loading) return loading;
  loading = new Promise<SnapApi | null>((resolve) => {
    const existing = document.getElementById(SCRIPT_ID);
    existing?.remove();
    const script = document.createElement("script");
    script.id = SCRIPT_ID;
    script.src = scriptUrl;
    script.async = true;
    script.dataset.clientKey = clientKey;
    const timer = window.setTimeout(() => done(null), timeoutMs);
    function done(api: SnapApi | null) {
      window.clearTimeout(timer);
      if (!api) loading = null;
      resolve(api);
    }
    script.onload = () => done(window.snap ?? null);
    script.onerror = () => done(null);
    document.head.appendChild(script);
  });
  return loading;
}

/**
 * Opens the payment page for a token. `onDone` runs when the guest finishes, leaves or closes it, and
 * should show the order's status page. Without Snap the guest goes to the gateway's own page, which
 * sends them back to the status page.
 */
export async function openPayment(
  config: { scriptUrl: string; clientKey: string },
  payment: { token: string; redirectUrl: string | null },
  onDone: () => void,
): Promise<"popup" | "redirect" | "failed"> {
  const snap = await loadSnap(config.scriptUrl, config.clientKey);
  if (snap) {
    try {
      snap.pay(payment.token, { onSuccess: onDone, onPending: onDone, onError: onDone, onClose: onDone });
      return "popup";
    } catch {
      // Snap refuses a second popup while one is open, or an expired token; fall through to the link.
    }
  }
  if (payment.redirectUrl?.startsWith("https://")) {
    window.location.assign(payment.redirectUrl);
    return "redirect";
  }
  return "failed";
}
