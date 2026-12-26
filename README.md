# QuickMark V1

Static, mobile-first image annotation site for GitHub Pages. No backend, accounts, or automatic uploads.

## Features
- Import images from clipboard, Photos, Files, drag-and-drop, HTTPS URLs and supported data:image URLs.
- Clear URL, Paste Link (replaces the full URL), Open/retry, Cancel, and persistent inline errors. Paste Image preserves an existing URL draft.
- Imports are guarded against stale results during network download, decoding and replacement confirmation. Existing work is preserved on failed or canceled imports. Network timeout: 15 seconds. URL download cap: 25 MB.
- Main toolbar: Select | Circle | Arrow | Note | Pen | More. Select can pan on empty image space; two-finger gestures pan and zoom.
- More includes Import and Color Picker alongside the existing annotation and image-editing tools.
- Color Picker: Point sampling and alpha-weighted Average Area sampling; redaction-covered pixels are excluded. Copy HEX/RGB or Use Color to update the drawing color without modifying annotations.
- Existing annotation tools, crop/rotate/resize, undo/redo, IndexedDB autosave, Copy/Share/Download PNG, and themes remain.

- Clear (top bar) removes all annotations, crop, rotation and resize, keeping the image. Undo restores them.

- A newer import replaces a pending one. Color Picker also excludes a small safety margin around redactions.

## Browser limitations
- Clipboard APIs require browser support and permissions. Use manual Paste, Photos, or Files if blocked.
- CORS, login and hotlink restrictions may prevent URL import. No proxy or bypass is included.
- HEIC works only where the browser can decode it.
- iOS Safari and Android Chrome still require physical-device verification. Desktop Chromium tests do not prove mobile compatibility.

## Local preview

Run `python -m http.server 8080` in the project directory and open `http://localhost:8080`.
Clipboard functionality generally requires HTTPS or localhost.

## GitHub Pages

Deploy the four root files (`index.html`, `styles.css`, `app.js`, `README.md`) through repository Settings > Pages. No deployment is performed by this package.
