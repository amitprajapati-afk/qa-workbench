import type { Config } from "tailwindcss";

export default {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        cream: "#FFF6E5",
        card: "#FFFFFF",
        ink: "#1B1A2E",
        soft: "#6B6880",
        line: "#1B1A2E",
        primary: "#3D5AFE",
        mint: "#12B886",
        coral: "#FF5C4D",
        sun: "#FFC83D",
        pink: "#FF7AB8",
        sky: "#4FC3F7",
      },
      boxShadow: {
        pop: "4px 4px 0 0 #1B1A2E",
        "pop-sm": "2px 2px 0 0 #1B1A2E",
      },
      fontFamily: {
        sans: ["var(--font-ui)", "system-ui", "sans-serif"],
        display: ["var(--font-display)", "system-ui", "sans-serif"],
        mono: ["var(--font-mono)", "ui-monospace", "monospace"],
      },
    },
  },
  plugins: [],
} satisfies Config;
