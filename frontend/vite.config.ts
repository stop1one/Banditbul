import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const backend = `http://127.0.0.1:${process.env.BANDITBUL_PORT ?? "8765"}`;

export default defineConfig({
  plugins: [react()],
  server: {
    host: "127.0.0.1", // 외부 접속을 열지 않는다.
    port: 5173,
    strictPort: true,
    proxy: { "/api": { target: backend, changeOrigin: false } },
  },
  build: { target: "es2022", chunkSizeWarningLimit: 2500 },
});
