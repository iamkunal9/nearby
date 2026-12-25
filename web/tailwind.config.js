export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        canvas: "var(--canvas)",
        "canvas-raised": "var(--canvas-raised)",
        "canvas-deep": "var(--canvas-deep)",
        ink: "var(--ink)",
        "ink-soft": "var(--ink-soft)",
        "ink-faint": "var(--ink-faint)",
        accent: "var(--accent)",
        "accent-strong": "var(--accent-strong)",
        "accent-wash": "var(--accent-wash)",
        "accent-fill": "var(--accent-fill)",
        "accent-fill-strong": "var(--accent-fill-strong)",
        "on-accent": "var(--on-accent)",
        edge: "var(--edge)",
        alert: "var(--alert)",
      },
      // Transforms and opacity only, so phones can animate during a transfer.
      keyframes: {
        scanpulse: {
          "0%": { transform: "scale(1)", opacity: "0.5" },
          "65%": { opacity: "0.07" },
          "100%": { transform: "scale(var(--reach))", opacity: "0" },
        },
        arrive: {
          from: { opacity: "0", transform: "translate(var(--from-x, 0), var(--from-y, 0)) scale(0.7)" },
        },
        leave: {
          to: { opacity: "0", transform: "translate(var(--from-x, 0), var(--from-y, 0)) scale(0.8)" },
        },
        travel: {
          "0%": { opacity: "0", transform: "translate(var(--start-x), var(--start-y)) scale(0.6)" },
          "20%, 80%": { opacity: "1" },
          "100%": { opacity: "0", transform: "translate(var(--end-x), var(--end-y)) scale(0.7)" },
        },
        searching: { "50%": { opacity: "0.2" } },
        land: {
          "0%": { opacity: "0", transform: "scale(0.8)" },
          "60%": { opacity: "1", transform: "scale(1.05)" },
        },
        sheet: { from: { transform: "translateY(60%)" } },
      },
      animation: {
        scanpulse: "scanpulse 3.9s ease-out infinite",
        arrive: "arrive 480ms cubic-bezier(0.2, 1.3, 0.4, 1) backwards",
        leave: "leave 280ms ease-in forwards",
        travel: "travel 2s ease-in-out infinite",
        searching: "searching 1.2s ease-in-out infinite",
        land: "land 380ms cubic-bezier(0.2, 0.9, 0.3, 1) backwards",
        sheet: "sheet 320ms cubic-bezier(0.2, 0.9, 0.3, 1) backwards",
      },
    },
  },
  plugins: [],
};
