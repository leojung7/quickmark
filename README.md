# QuickMark V1

Static, mobile-first image annotation site for GitHub Pages. No backend, accounts, or automatic uploads.

## Features
- Import images from clipboard, Photos, Files, drag-and-drop, HTTPS URLs and supported data:image URLs.
- Clear URL, Paste Link (replaces the full URL), Open/retry, Cancel, and persistent inline errors. Paste Image preserves an existing URL draft.
- Imports are guarded against stale results during network download, decoding and replacement confirmation. Existing work is preserved on failed or canceled imports. Network timeout: 15 seconds. URL download cap: 25 MB.
- Main toolbar: AI Check | Select | Circle | Note | Pen | More. Arrow is in More. Select can pan on empty image space; two-finger gestures pan and zoom.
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
The leftmost AI Check button (also available on the import screen) inspects limited metadata-like text locally. This is not AI detection. Optionally enter a trusted HTTPS classifier endpoint and explicitly confirm image upload. POST multipart `image`; response JSON `{ "label": "ai" | "human" | "uncertain", "score": 0.0..1.0 }`. No model or endpoint is bundled. Endpoint must support browser CORS; never embed secret API keys. Classifier assessments are not proof.

AI Check is now the leftmost main toolbar action; Arrow moved to More. Source selector: Unknown, Photo, Screenshot, Video frame. Video-frame guidance explicitly warns that one still frame cannot establish video origin.

### Advanced AI workflow
- Local video import (max 200 MB) extracts 3–6 PNG frames between 20% and 80% of the video duration (three-frame default: 20%, 50%, 80%), capped at 1280 px on the longest side. Browser codec support varies. The video is not uploaded; frames are sent only after explicit approval.
- Model endpoint contract: POST multipart field `image`; JSON `{ "label": "ai"|"human"|"uncertain", "score": 0..1, "regions": [{"x":0..1,"y":0..1,"w":0..1,"h":0..1,"score":0..1}] }`. Regions are optional normalized rectangles. A model must actually produce them; QuickMark never invents them.
- Selected frames are classified independently. No invented combined confidence score. Region highlighting applies only to a single imported still image and creates editable yellow rectangles, not destructive changes.
- Source URL field records a user-provided URL but does not authenticate or reverse-search it. Downloadable JSON report records the model responses, source type, and limitations.
- No trained AI model, video-specific temporal model, reverse-image search, C2PA signature verifier, or service backend is bundled. Without a compatible classifier endpoint, no pixel-based AI detection occurs.

### AI lifecycle and reporting
- Importing/replacing an image or confirming Clear resets AI frames, model results, highlights, evidence, and reports while keeping the configured endpoint by default. Closing the AI panel aborts active requests; pagehide revokes frame preview URLs.
- Model results carry a session ID and transform key (rotation, crop, output size). Suggested region highlighting is disabled after an image replacement or transform change.
- The JSON report includes session ID, image dimensions, transform, bytes scanned, truncation status, SHA-256 hashes when available, and whether analysis matches the current session. No model is bundled.
- Classification responses are capped at 256 KiB; user cancellation and 60-second timeout are reported separately.

### Verification performed for this update
- JavaScript syntax check and static HTML ID/reference checks passed.
- Toolbar order, More > Arrow, AI sheet controls, reset/abort/transform guards, and report fields were checked in source.
- The CSP and stylesheet are unchanged. Export PNG rendering, PNG download, rotation, and IndexedDB opening functions were compared to the prior package and are unchanged.
- Browser interaction, end-to-end classifier responses, video decoding, and physical iOS/Android regression tests have **not** been executed in this environment.

## Unified AI Check and clipboard-first workflow
- **Main toolbar:** AI Check | Select | Circle | Note | Pen | More. Arrow remains in More. The import screen also has **AI Check** and **Paste & AI Check**. The latter reuses the existing Paste Image API and manual paste-box fallback. AI Check also has **Use Clipboard Image** and its own manual paste box. Browser clipboard permissions vary.
- **Video frame picker:** Video buttons appear beside Photos and Files on the import screen and in More > Import. The local-only video picker accepts supported `video/*` files up to 200 MB, provides a timeline slider, timestamp, 0.1-second step controls, and 20/50/80% shortcuts. **Use Frame in Editor** imports a PNG with source type `video` and frame time so existing crop/rotate/annotations/PNG export apply. Exact decoded frame accuracy and supported codecs depend on browser.
- **Video batch check:** Inside AI Check, select 3–6 representative frames. Each frame is classified independently after explicit consent; a set of still frames does **not** authenticate the entire video.
- **Original bytes and provenance:** Original imported blobs are retained in memory until replacement/clear. After an IndexedDB restore only the stored image is available, so original metadata may be lost. Local structured PNG/JPEG/WebP metadata/chunk inspection reports hints, **not verified authorship**. `hasExifCamera` is only a textual camera-field hint, not camera authentication. C2PA signature verification is **not built in**; users can optionally enter a trusted HTTPS verifier and consent to upload the original. The verifier must return JSON `{ "status": "verified" | "invalid" | "not_found" | "unknown" }`. QuickMark does not independently validate signatures.
- **Classifier:** Backward-compatible multipart POST field `image`, response `{ "label": "ai" | "human" | "uncertain", "score": 0..1, "regions": [...] }`. Optional `modelId`, `modelVersion`, `band`, `calibration`, `subSignals` are displayed in per-view JSON reports. The optional multi-view forensic pass sends the original still plus three deterministic crops after consent. Scores are **never combined** into a fake overall probability. Region highlighting uses only full-image boxes.
- **Report:** JSON includes source type, video frame time, current session/dimensions/transform, evidence scan bytes/truncation, camera/C2PA hints, session match status, SHA-256 hashes for original/stored/analyzed blobs (when Web Crypto is available), per-view model results and limits. No hash or metadata alone proves authenticity.

## Reference backend and evaluation
- `server/app.py` is a FastAPI **adapter**, not a pretrained model. It intentionally returns HTTP 503 until `QUICKMARK_MODEL_PLUGIN` names a real installed model module exposing `predict(PIL.Image) -> dict`. Install `fastapi uvicorn python-multipart pillow`, configure `QUICKMARK_ALLOWED_ORIGINS`, and deploy behind HTTPS with authentication and rate limiting. Never expose secrets in the static site.
- `server/eval_holdout.py` requires a real holdout manifest (`path,label,split,generator,kind`) and model plugin returning `ai_probability` in `[0,1]`. It tests original, JPEG quality-60 recompression, half-size resize and center crop; reports AUROC and FPR at fixed recall by group. Include real HDR, screenshot, CGI and other hard negatives and out-of-generator holdouts. **No datasets, model, or accuracy figures are bundled or simulated.**

## Verification limits
JS syntax and static HTML ID checks are included in the release verification. Browser gesture, clipboard, video codec, actual model/C2PA endpoint, and physical iPhone/iPad/Android tests remain necessary. Existing editing code is retained, but automated static checks do not certify real-device behavior.

- Suggested region rectangles are disabled on rotated, cropped or resized images because model coordinates refer to original pixels. Video source type and frame time persist as optional IndexedDB session metadata.

### Workflow clarifications
- The options bar is context-sensitive: it appears for drawing tools or a selection, not an idle Select tool. Redact and Eraser hide the color controls unless a non-redacted annotation is selected.
- Clipboard import only opens AI Check after a successful request; cancelled clipboard prompts do not affect later imports.
- Video batch mode samples 3–6 frames, not a complete video authenticity assessment.
- Image uploads to classifier or C2PA verifier require explicit confirmation. C2PA verification is independent of probabilistic detection.
- Classifier plugin returns `{label: "ai" | "human" | "uncertain", score: 0..1}` where `score` is confidence in the returned label. Evaluation datasets use `ai_probability` (probability of AI), which is **not** interchangeable with `score` for human predictions. An adapter must map AI to `score`, human to `1-score`, and abstain/exclude uncertain cases according to a documented evaluation policy.
- Missing or generic upload MIME types may be accepted only after Pillow confirms PNG, JPEG, or WebP content.
