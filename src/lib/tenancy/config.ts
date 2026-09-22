import type { TenantConfig } from "@/types/ordering";

const tenantConfigs = {
  "nostro-cafe": {
    id: "tenant_nostro_cafe",
    slug: "nostro-cafe",
    name: "Nostro Cafe",
    shortName: "Nostro",
    locationName: "Nostro Cafe Tebet",
    currency: "IDR",
    preview: true,
    serviceModes: ["DINE_IN", "TAKEAWAY"],
    paymentChannels: ["QRIS", "GOPAY", "VIRTUAL_ACCOUNT"],
    theme: {
      primary: "#b44e2b",
      primaryStrong: "#71301f",
      accent: "#d89245",
      canvas: "#e9e4de",
      surface: "#fffdf8",
      ink: "#211c18",
      mutedInk: "#6b625a",
    },
  },
} satisfies Record<string, TenantConfig>;

export function getTenantBySlug(slug: string): TenantConfig | null {
  return tenantConfigs[slug as keyof typeof tenantConfigs] ?? null;
}

export function getTenantStaticParams() {
  return Object.keys(tenantConfigs).map((tenantSlug) => ({ tenantSlug }));
}
