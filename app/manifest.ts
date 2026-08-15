import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Blind Chart",
    short_name: "Blind Chart",
    description: "Call the next move in five seconds.",
    start_url: "/",
    display: "standalone",
    background_color: "#070907",
    theme_color: "#070907",
    orientation: "portrait",
    icons: [
      {
        src: "/favicon.svg",
        sizes: "any",
        type: "image/svg+xml",
        purpose: "any maskable",
      },
    ],
  };
}
