import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  define: { __CAMERA_EFFECT_DIR__: JSON.stringify("camera-effects/test") },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
    // Allow explicit stylesheet fixtures without injecting application styles in every test.
    css: { include: [/\.css\?raw$/] },
  },
});
