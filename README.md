# QuickMark V1

Lightweight, mobile-first, privacy-focused image annotation web app.

**Core flow:** Import Image → Annotate → Copy / Share / Download PNG → Paste into Chat.

No backend, no accounts, no analytics, and no automatic uploads. All image processing stays on the user's device.

## Files

- `index.html` — Semantic layout with strict Content Security Policy (no inline scripts)
- `styles.css` — Mobile-first responsive styling, safe-area support, ≥44×44 px touch targets, light/dark themes, reduced-motion support
- `app.js` — Canvas renderer, pointer gesture arbitration, reversible crop/rotate/resize, import safety lifecycle, Image Color Picker, atomic IndexedDB autosave, multi-tab protection, export/copy/share/download
- `README.md` — Project overview and GitHub Pages deployment guide

## Features

- **Improved Image Import:**
  - **Sources:** Paste Image, Photos picker, Files picker, desktop drag-and-drop, and validated `https://` image links.
  - **Independent controls:** `Paste Link` replaces the URL input text only; `Paste Image` imports image content only without overwriting an existing URL draft; `Clear` empties the URL input.
  - **Cancel & retry:** Active URL imports can be canceled across `Connecting`, `Downloading`, `Decoding`, and `Ready to replace` stages without modifying the current image, annotations, undo history, or autosaved work.
  - **Persistent errors & limits:** 15-second network timeout (cleared before image decoding so slow decoding is not mislabeled as a network timeout), 25 MB download cap, and clear error messages for HTTP errors, unsupported formats (e.g., SVG/HEIC), CORS blocks, and clipboard restrictions.
  - **Clear All safety:** Confirming Clear All cancels active downloads and invalidates pending decodes/confirmations so older imports cannot restore deleted work.
- **Main toolbar:** `Select | Circle | Arrow | Note | Pen | More` (`Select` is the default tool after import).
- **More menu:** `Text`, `Highlight` (35% fixed opacity), `Eraser`, `Redact` (solid black, opaque), `Rectangle`, `Line`, `Crop`, `Rotate`, `Resize`, `Color Picker`, `List`, `Theme`, and `Import`.
- **Image Color Picker (`More > Color Picker`):**
  - **Point mode:** Tap or drag on the image to inspect exact sRGB pixel colors with a live loupe preview, swatch, HEX, and RGB values.
  - **Average Area mode:** Drag a rectangle in any direction to compute the alpha-weighted arithmetic average of visible sRGB pixels (fully transparent pixels excluded).
  - **Copy & Use Color:** Copy `HEX` or `RGB` (with manual text selection fallback if clipboard access is unavailable). `Use Color` applies the sampled color to QuickMark's existing drawing/custom color setting and returns to the previous tool without creating undo entries or recoloring existing annotations.
  - **Redaction privacy:** Redacted areas never expose underlying image pixels. Point mode displays `Redacted area`; Average Area mode excludes redacted pixels (displaying `No available colors to sample.` if all selected pixels are redacted or transparent).
- **Touch targets & gestures:** Interactive controls maintain ≥44×44 CSS px effective touch targets. One finger draws/edits/samples; two fingers pinch-zoom and pan safely (canceling any unfinished sampling or drawing gesture).
- **Image transforms & export:** Reversible crop, 90° CW/CCW rotation, output resize, undo/redo, atomic IndexedDB autosave (`quickmark_v2`), multi-tab protection, and PNG export (`Copy Image`, `Share Image`, `Download PNG`).

## Known Mobile & Browser Limitations

- **Clipboard API:** `Paste Image`, `Paste Link`, `Copy HEX/RGB`, and `Copy Image` depend on browser HTTPS permissions. When blocked (common on iOS Safari), use the built-in press-and-hold paste box, manual text selection, or `Share Image` / `Download PNG`.
- **CORS:** Direct `https://` URL imports only succeed when the remote server allows cross-origin requests. If blocked, download/screenshot the image and import via Photos or Files.
- **HEIC:** Supported only where the browser natively decodes HEIC/HEIF.

## Deploy to GitHub Pages

1. Push `index.html`, `styles.css`, `app.js`, and `README.md` to the root of your repository.
2. Open **Settings → Pages** and deploy from your chosen branch `/ (root)` with **Enforce HTTPS** enabled.
3. For local preview over HTTP:

```bash
python -m http.server 8080
```
