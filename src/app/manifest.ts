import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Servana",
    short_name: "Servana",
    start_url: "/",
    display: "browser",
    background_color: "#f6efe3",
    theme_color: "#1f5c4b",
    icons: [
      { src: "/icons/android-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/android-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/android-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
