# Runtime brand

Shared palette, typography, and logo assets for the portal and future extension UI.

## Colors

| Token | Value | Role |
| --- | --- | --- |
| Ink Black | `#111111` | Primary dark background |
| Cream | `#F3EEE3` | Primary light background and dark-mode text |
| Burnt Orange | `#D9541E` | Brand accent, logo dot, charts, focus rings |
| Accent text | `#F58A60` (dark) / `#A53C12` (light) | Small orange text that must meet WCAG AA |
| Accent fill | `#C24713` | Filled buttons with white text (about 5:1 contrast) |

Blue (`#2F6BFF`) has been retired and must not be used as a brand or accent colour.

Import [`tokens.css`](./tokens.css) for the CSS custom properties.

## Typography

- **Space Grotesk** 600–700 — wordmark and headings
- **Inter** 400–600 — body, forms, and dashboard labels
- Enable `font-variant-numeric: tabular-nums` for time values
- Self-host variable fonts via Fontsource; keep system-ui fallbacks
- Keep normal-size text at WCAG AA contrast on charcoal

## Logo

- Source tile: [`assets/runtime-logo-tile.png`](./assets/runtime-logo-tile.png) — white R on charcoal
- Pair the tile with the live **Runtime** wordmark in Space Grotesk 700
- Keep the mark white across sizes and surfaces
- Derived icons live in `assets/icons/` after `npm run build -w @runtime/brand`
- If the tile is missing, use a temporary white R wordmark treatment

## Usage

```css
@import '@runtime/brand/tokens.css';
```

Wire portal and extension assets from this package. Do not introduce gradients, stock imagery, or decorative badges.
