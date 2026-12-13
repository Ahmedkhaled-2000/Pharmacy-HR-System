/** @type {import('tailwindcss').Config} */
export default {
  darkMode: ["class", '[data-theme="dark"]'],
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  corePlugins: {
    preflight: false,
  },
  theme: {
    extend: {
      colors: {
        border: "var(--border)",
        input: "var(--border)",
        ring: "var(--primary)",
        background: "var(--background)",
        foreground: "var(--text)",
        primary: {
          DEFAULT: "var(--primary)",
          foreground: "#ffffff",
        },
        secondary: {
          DEFAULT: "var(--surface-muted)",
          foreground: "var(--text)",
        },
        destructive: {
          DEFAULT: "var(--danger)",
          foreground: "#ffffff",
        },
        muted: {
          DEFAULT: "var(--surface-muted)",
          foreground: "var(--muted)",
        },
        accent: {
          DEFAULT: "var(--accent-tint)",
          foreground: "var(--accent)",
        },
        card: {
          DEFAULT: "var(--surface-card)",
          foreground: "var(--text)",
        },
      },
      borderRadius: {
        lg: "var(--radius-lg, 20px)",
        md: "var(--radius, 16px)",
        sm: "var(--radius-sm, 10px)",
      },
    },
  },
  plugins: [],
};
