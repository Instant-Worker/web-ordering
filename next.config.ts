import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  experimental: {
    serverActions: {
      // AI menu import (10 MB of photos/PDFs, see MENU_FILES_MAX_BYTES) and dish photos (up to 10 MB each),
      // plus form overhead.
      bodySizeLimit: "12mb",
    },
  },
};

export default nextConfig;
