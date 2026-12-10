import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { tanstackRouter } from "@tanstack/router-plugin/vite";

export default defineConfig({
  plugins: [
    tanstackRouter({
      target: "react",
      autoCodeSplitting: true,
    }),
    react(),
  ],
  build: {
    outDir: "../internal/web/dist",
    emptyOutDir: true,
    rollupOptions: {
      output: {
        // Libraries change far less often than app code. Keeping them in
        // their own chunks means a new Bigflix build only invalidates the
        // small app chunk; browsers keep the cached vendor files (served
        // with a one-year immutable Cache-Control by the Go server).
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (/node_modules\/(react|react-dom|scheduler)\//.test(id)) return "vendor-react";
          if (id.includes("@tanstack")) return "vendor-router";
          if (id.includes("@bufbuild") || id.includes("@connectrpc")) return "vendor-rpc";
          return undefined;
        },
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: {
      "/bigflix.v1.BigflixService": "http://127.0.0.1:3000",
      "/media": "http://127.0.0.1:3000",
    },
  },
});
