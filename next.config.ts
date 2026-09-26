import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  experimental: {
    serverActions: {
      // Menu photos and PDFs for the AI import (10 MB in total, see MENU_FILES_MAX_BYTES), plus form overhead.
      bodySizeLimit: "12mb",
    },
  },
};

export default nextConfig;
