import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  experimental: {
    // Dish photos are up to 10 MB; the multipart envelope needs a little room on top.
    serverActions: { bodySizeLimit: "12mb" },
  },
};

export default nextConfig;
