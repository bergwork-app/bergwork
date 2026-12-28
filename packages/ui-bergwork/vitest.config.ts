import { defineConfig } from "vitest/config";

// eigene Datei: vite.config.ts zeigt auf demo/
export default defineConfig({ test: { include: ["schliff/nachladen.test.ts", "schliff/brand/*.test.ts"] } });
