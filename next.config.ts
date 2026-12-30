import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The Worker resolves the document snapshot before rendering. Send its
  // metadata in <head> so browsers discover the configured icon immediately.
  htmlLimitedBots: /.*/,
};

export default nextConfig;
