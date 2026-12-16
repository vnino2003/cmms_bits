# Client brand asset provenance

| File | Source | Retrieved | Size | SHA-256 | Authorization |
|---|---|---|---|---|---|
| `bits-biomedical-logo.png` | `https://www.bitsbiomedical.com/wp-content/uploads/2025/09/RGB-LOGO.4-1.png` (the logo shown in the header of the company's public website) | 7 Dec 2026 | 300 × 174 px, RGBA PNG, 9,647 bytes | `6f4c8626a970577bfb55b0c9306e56ce2585c0060712ef0f05c95438f2638623` | Requested by the project owner on 7 Dec 2026, who identified BITS Biomedical Inc. as the client this system is built for. **Still to confirm:** written permission from BITS Biomedical Inc. to use the logo in this portal, and an official high-resolution or vector (SVG) master. |

The file is used unmodified. It is not redrawn, recoloured or traced. On dark backgrounds it sits on a white plate.
No other image, photograph, client logo or text from the company website is used in this project.

If permission is withdrawn, delete `packages/ui/public/brand/client/`. `SiteWordmark.vue` then shows the text wordmark instead.

## Typeface (public website and staff sign-in)

The public website and the staff sign-in page use Montserrat, bundled from the npm package
`@fontsource-variable/montserrat` (SIL Open Font License). No font file is loaded from a third-party
server. The look follows the company's general idiom (light large headings, uppercase labels, square
buttons, BITS green); no layout, image or text is copied from the company website.
