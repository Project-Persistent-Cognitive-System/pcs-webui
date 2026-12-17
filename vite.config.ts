import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "react-runtime", test: /node_modules[\\/](react-dom|react|scheduler)[\\/]/, priority: 30 },
            { name: "collections", test: /node_modules[\\/](@internationalized|react-stately|@react-stately)[\\/]/, priority: 20 },
            { name: "icons", test: /node_modules[\\/]lucide-react[\\/]/ },
            { name: "query", test: /node_modules[\\/]@tanstack[\\/]/ },
            { name: "validation", test: /node_modules[\\/]zod[\\/]/ },
          ],
        },
      },
    },
  },
});
