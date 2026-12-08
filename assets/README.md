# RunTime brand kit

Automatic coding time tracking. Built for developers.

## Identity
Cream #F3EEE3, Ink Black #111111, Burnt Orange #D9541E. Orange replaces blue. Dark logo uses cream; light logo uses ink. Both have transparent backgrounds. The diagonal cut is traced from the latest supplied design. SVG outlines are raster-derived, not original font outlines; review at large sizes before print. The R app icon is a proposed companion mark, not an approved original logo.

## Usage
Use logos/runtime-dark.svg on dark surfaces and runtime-light.svg on light surfaces. Keep clear space of at least half the capital height. For tiny sizes use the app icon. Use accent-text tokens for small text rather than raw orange. UI surface and border colors are proposed supporting neutrals.

## Fonts
Install via `npm install @fontsource/inter @fontsource/space-grotesk @fontsource/jetbrains-mono` and import typography/fonts.css in your build. Font binaries are not included. Inter for UI, Space Grotesk for headings, JetBrains Mono for code and metrics. The wordmark is custom artwork, not a font. Fontsource packages include their respective licenses.

## Integration
Copy web/ assets into public/ and link favicon.svg, apple-touch-icon.png and site.webmanifest. Adjust manifest paths to your deployment. Use extensions/icon-{size}.png for Chrome MV3 and the 128px icon for IDE extensions. Import tokens/brand.css for theme variables. Social assets include OG, banner and splash layouts. No store-specific screenshots or platform approval is implied.
