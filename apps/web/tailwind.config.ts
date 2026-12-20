import type { Config } from "tailwindcss";

export default {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        chassis: "#232A31",
        panel: "#2E363E",
        seam: "#3B444D",
        dim: "#8B96A1",
        paper: "#EEF1F4",
        ink: "#14191E",
        amber: "#E8A33D",
        pass: "#4FAE7A",
        fail: "#D8564D",
      },
      fontFamily: {
        sans: ["var(--font-ui)", "system-ui", "sans-serif"],
        mono: ["var(--font-mono)", "ui-monospace", "monospace"],
      },
    },
  },
  plugins: [],
} satisfies Config;
