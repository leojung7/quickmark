# QuickMark V1

Lightweight, mobile-first, privacy-focused image annotation web app.

**Core flow:** Import Image → Annotate → Copy / Share / Download PNG → Paste into Chat.

No backend, no accounts, no analytics, and no automatic uploads. All image processing stays on the user's device.

## Files

- `index.html` — Semantic layout with strict Content Security Policy (no inline scripts)
- `styles.css` — Mobile-first responsive styling, safe-area support, light/dark themes, reduced-motion support
- `app.js` — Canvas renderer, pointer gesture arbitration, reversible crop/rotate/resize, atomic IndexedDB autosave, multi-tab protection, export/copy/share/download
- `README.md` — Project overview and GitHub Pages deployment guide

## Features

- **Import:** Clipboard paste, Photos picker, Files picker, drag-and-drop (desktop), and validated `https://` image links (with CORS/timeout/size guards). Supports PNG, JPEG, WebP, and HEIC where supported by the browser (with a helpful error otherwise).
- **Main toolbar:** `Select | Circle | Arrow | Note | Pen | More` (`Select` is the default tool after import).
- **Combined Select tool:** Tap annotations to select (border + touch-friendly resize handles), drag an object body to move it, drag handles to resize it, tap empty canvas to deselect, drag empty canvas to pan, and tap already-selected overlapping objects to cycle selection underneath. Two-finger pinch zooms and two-finger drag pans anywhere.
- **More menu:** `Text`, `Highlight` (35% fixed opacity, layered under opaque marks), `Eraser`, `Redact` (solid black, opaque), `Rectangle`, `Line`, `Crop`, `Rotate` (expandable 90° Left / Right), `Resize`, `List`, and `Theme`.
- **Colors & thickness:** 6 preset colors plus a custom RGB / HEX color picker (native `<input type="color">` + manual HEX/RGB inputs, persisted locally, automatic luminance contrast), and `Thin` / `Med` / `Thick` presets. Redaction is permanently black. No transparency slider.
- **Image transforms:** Reversible crop (8 touch handles + move), 90° CW/CCW rotation, and output resize (aspect ratio locked by default, presets included).
- **Undo / Redo:** Covers drawing, shapes, notes, text, movement, resizing, deletion, crop, rotation, and image resize.
- **Gestures & viewport:** One finger draws/edits, two fingers pinch-zoom and pan, late second finger cancels active stroke cleanly, `pointercancel`/`lostpointercapture` roll back safely, zoom preserved across mobile browser bar/keyboard resizes, Fit to Screen button.
- **Autosave & recovery:** Atomic single-record IndexedDB persistence (`quickmark_v2`), legacy v1 migration, storage quota error banner, unsaved-change `beforeunload` warning, multi-tab conflict warning, and Clear Saved Data action.
- **Export:** Dedicated PNG export sheet with live preview (press-and-hold copyable on iOS), `Copy Image` (Safari-safe synchronous `ClipboardItem` promise), `Share Image` (Web Share API with files), and `Download PNG`. Redaction privacy note shown when redactions are present.

## Deploy to GitHub Pages

1. Create a new public (or private, on supported plans) repository on GitHub (e.g., `quickmark`).
2. Upload `index.html`, `styles.css`, `app.js`, and `README.md` to the root of the `main` branch.
3. In GitHub, open **Settings → Pages**.
4. Under **Build and deployment**, set **Source** to **Deploy from a branch**.
5. Select branch **`main`** and folder **`/ (root)`**, then click **Save**.
6. Wait ~1 minute and open `https://<your-username>.github.io/quickmark/`.
7. *(Recommended)* Configure a custom domain under **Settings → Pages → Custom domain** so QuickMark's browser storage (IndexedDB) stays isolated from any other sites hosted under the same GitHub Pages account.
8. Verify HTTPS is enforced (**Enforce HTTPS** checked) — required for Clipboard API and Web Share API on iOS and Android.

## Local Preview

Serve the folder over HTTP (required for strict CSP and Clipboard API testing):

```bash
python -m http.server 8080
```

Then open `http://localhost:8080`.
