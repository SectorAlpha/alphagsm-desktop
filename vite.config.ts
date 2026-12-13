import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Local sibling checkouts are symlinked into this repo, and
// new-website/context/alphagsm-desktop points back here. Vite's
// dependency scan globs **/*.html with symlink following on, so that
// cycle allocates until Node aborts and the window stays blank.
export default defineConfig({
  plugins: [react()],
  optimizeDeps: {
    entries: ["index.html"],
  },
  server: {
    watch: {
      followSymlinks: false,
      ignored: ["**/src-tauri/**"],
    },
  },
});
