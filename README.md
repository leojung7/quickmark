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

### Experimental AI Check
More > AI Check inspects limited metadata-like text locally. This is not AI detection. Optionally enter a trusted HTTPS classifier endpoint and explicitly confirm image upload. POST multipart `image`; response JSON `{ "label": "ai" | "human" | "uncertain", "score": 0.0..1.0 }`. No model or endpoint is bundled. Endpoint must support browser CORS; never embed secret API keys. Classifier assessments are not proof.

AI Check is now the leftmost main toolbar action; Arrow moved to More. Source selector: Unknown, Photo, Screenshot, Video frame. Video-frame guidance explicitly warns that one still frame cannot establish video origin.

### Advanced AI workflow
- Local video import (max 200 MB) extracts 3 PNG frames at 20%, 50%, and 80% of the video duration, capped at 1280 px on the longest side. Browser codec support varies. The video is not uploaded; frames are sent only after explicit approval.
- Model endpoint contract: POST multipart field `image`; JSON `{ "label": "ai"|"human"|"uncertain", "score": 0..1, "regions": [{"x":0..1,"y":0..1,"w":0..1,"h":0..1,"score":0..1}] }`. Regions are optional normalized rectangles. A model must actually produce them; QuickMark never invents them.
- Three frames are classified independently. No invented combined confidence score. Region highlighting applies only to a single imported still image and creates editable yellow rectangles, not destructive changes.
- Source URL field records a user-provided URL but does not authenticate or reverse-search it. Downloadable JSON report records the model responses, source type, and limitations.
- No trained AI model, video-specific temporal model, reverse-image search, C2PA signature verifier, or service backend is bundled. Without a compatible classifier endpoint, no pixel-based AI detection occurs.
