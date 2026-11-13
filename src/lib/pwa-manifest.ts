/** Web app manifest of one Servana app. Each app installs to its own start page, never the marketing home. */
export function appManifest(name: string, startUrl: string, scope: string) {
  return {
    name,
    short_name: name,
    start_url: startUrl,
    scope,
    display: "browser" as const,
    background_color: "#f6efe3",
    theme_color: "#0b6477",
    icons: [
      { src: "/icons/android-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/android-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/android-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" as const },
    ],
  };
}
