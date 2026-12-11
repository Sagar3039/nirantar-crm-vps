const plugin = require("tailwindcss/plugin");
const palette = require("tailwindcss/colors");

/**
 * Colored text in both themes. A class such as text-red-300 is a light red made for the dark ground; on the light theme
 * the same class is a dark red. Each shade below is a CSS variable: the Tailwind color itself on dark, a darker shade of
 * the same hue on light (hues that look bright at a given shade go one step further, so text stays readable on white).
 * Only text colors are mapped: tints (bg-red-500/10), borders and solid fills work on both grounds as they are.
 */
const TEXT_HUES = ["red", "orange", "amber", "yellow", "lime", "green", "emerald", "teal", "cyan", "sky", "blue", "indigo", "violet", "purple", "fuchsia", "pink", "rose"];
const BRIGHT = new Set(["orange", "amber", "yellow", "lime", "green", "emerald", "teal", "cyan", "sky"]);
const ON_LIGHT = { 50: 950, 100: 900, 200: 800, 300: 700, 400: 600, 500: 600 };
const ON_LIGHT_BRIGHT = { 50: 950, 100: 950, 200: 900, 300: 800, 400: 700, 500: 700 };
const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(" ");
const textVars = { dark: {}, light: {} };
const textColor = {};
for (const hue of TEXT_HUES) {
  textColor[hue] = {};
  for (const [shade, onLight] of Object.entries(BRIGHT.has(hue) ? ON_LIGHT_BRIGHT : ON_LIGHT)) {
    textColor[hue][shade] = `rgb(var(--t-${hue}-${shade}) / <alpha-value>)`;
    textVars.dark[`--t-${hue}-${shade}`] = channels(palette[hue][shade]);
    textVars.light[`--t-${hue}-${shade}`] = channels(palette[hue][onLight]);
  }
}

/** @type {import('tailwindcss').Config} */
module.exports = {
    darkMode: ["class"],
    content: ["./index.html", "./src/**/*.{ts,tsx,js,jsx}"],
  theme: {
  	extend: {
		fontFamily: {
			sans: ['Manrope', 'system-ui', 'sans-serif'],
			inter: ['Manrope', 'system-ui', 'sans-serif'],
			mono: ['"JetBrains Mono"', 'ui-monospace', 'Menlo', 'monospace']
		},
  		borderRadius: {
  			lg: 'var(--radius)',
  			md: 'calc(var(--radius) - 2px)',
  			sm: 'calc(var(--radius) - 4px)',
  			xl: '12px',
  			'2xl': '12px',
  			'3xl': '16px'
  		},
  		colors: {
  			canvas: 'hsl(var(--canvas) / <alpha-value>)',
  			surface: {
  				'1': 'hsl(var(--surface-1) / <alpha-value>)',
  				'2': 'hsl(var(--surface-2) / <alpha-value>)',
  				'3': 'hsl(var(--surface-3) / <alpha-value>)',
  				'4': 'hsl(var(--surface-4) / <alpha-value>)'
  			},
  			ink: {
  				DEFAULT: 'hsl(var(--ink) / <alpha-value>)',
  				'2': 'hsl(var(--ink-2) / <alpha-value>)',
  				'3': 'hsl(var(--ink-3) / <alpha-value>)',
  				'4': 'hsl(var(--ink-4) / <alpha-value>)'
  			},
  			line: {
  				DEFAULT: 'hsl(var(--line) / <alpha-value>)',
  				'2': 'hsl(var(--line-2) / <alpha-value>)',
  				'3': 'hsl(var(--line-3) / <alpha-value>)'
  			},
  			scrim: 'rgb(var(--scrim))',
  			background: 'hsl(var(--background))',
  			foreground: 'hsl(var(--foreground))',
  			card: {
  				DEFAULT: 'hsl(var(--card))',
  				foreground: 'hsl(var(--card-foreground))'
  			},
  			popover: {
  				DEFAULT: 'hsl(var(--popover))',
  				foreground: 'hsl(var(--popover-foreground))'
  			},
  			primary: {
  				DEFAULT: 'hsl(var(--primary))',
  				foreground: 'hsl(var(--primary-foreground))'
  			},
  			secondary: {
  				DEFAULT: 'hsl(var(--secondary))',
  				foreground: 'hsl(var(--secondary-foreground))'
  			},
  			muted: {
  				DEFAULT: 'hsl(var(--muted))',
  				foreground: 'hsl(var(--muted-foreground))'
  			},
  			accent: {
  				DEFAULT: 'hsl(var(--accent))',
  				foreground: 'hsl(var(--accent-foreground))'
  			},
  			destructive: {
  				DEFAULT: 'hsl(var(--destructive))',
  				foreground: 'hsl(var(--destructive-foreground))'
  			},
  			border: 'hsl(var(--border))',
  			input: 'hsl(var(--input))',
  			ring: 'hsl(var(--ring))',
  			chart: {
  				'1': 'hsl(var(--chart-1))',
  				'2': 'hsl(var(--chart-2))',
  				'3': 'hsl(var(--chart-3))',
  				'4': 'hsl(var(--chart-4))',
  				'5': 'hsl(var(--chart-5))'
  			},
  			sidebar: {
  				DEFAULT: 'hsl(var(--sidebar-background))',
  				foreground: 'hsl(var(--sidebar-foreground))',
  				primary: 'hsl(var(--sidebar-primary))',
  				'primary-foreground': 'hsl(var(--sidebar-primary-foreground))',
  				accent: 'hsl(var(--sidebar-accent))',
  				'accent-foreground': 'hsl(var(--sidebar-accent-foreground))',
  				border: 'hsl(var(--sidebar-border))',
  				ring: 'hsl(var(--sidebar-ring))'
  			}
  		},
  		textColor,
  		keyframes: {
  			'accordion-down': {
  				from: {
  					height: '0'
  				},
  				to: {
  					height: 'var(--radix-accordion-content-height)'
  				}
  			},
  			'accordion-up': {
  				from: {
  					height: 'var(--radix-accordion-content-height)'
  				},
  				to: {
  					height: '0'
  				}
  			},
  			'collapsible-down': { from: { height: '0', opacity: '0', overflow: 'hidden' }, to: { height: 'var(--radix-collapsible-content-height)', overflow: 'hidden' } },
  			'collapsible-up': { from: { height: 'var(--radix-collapsible-content-height)', overflow: 'hidden' }, to: { height: '0', opacity: '0', overflow: 'hidden' } }
  		},
  		animation: {
  			'accordion-down': 'accordion-down 0.2s ease-out',
  			'accordion-up': 'accordion-up 0.2s ease-out',
  			'collapsible-down': 'collapsible-down 0.22s cubic-bezier(0.22, 1, 0.36, 1)',
  			'collapsible-up': 'collapsible-up 0.18s ease-out'
  		}
  	}
  },
  plugins: [
    require("tailwindcss-animate"),
    plugin(({ addBase }) => addBase({
      ':root, [data-theme="dark"]': textVars.dark,
      '[data-theme="light"]': textVars.light,
    })),
  ],
}