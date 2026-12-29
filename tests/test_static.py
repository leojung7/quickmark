from pathlib import Path
from html.parser import HTMLParser
import re
root=Path(__file__).resolve().parent.parent
html=(root/'index.html').read_text(encoding='utf-8')
js=(root/'app.js').read_text(encoding='utf-8')
css=(root/'styles.css').read_text(encoding='utf-8')
class IDs(HTMLParser):
 def __init__(self):super().__init__();self.ids=[]
 def handle_starttag(self,tag,attrs):
  d=dict(attrs)
  if 'id' in d:self.ids.append(d['id'])
p=IDs();p.feed(html)
assert len(p.ids)==len(set(p.ids)), 'Duplicate HTML IDs'
missing=set(re.findall(r"\$\('([^']+)'\)",js))-set(p.ids)
assert not missing,missing
assert 'media-src blob:' in html
assert 'syncAiHighlight' not in js
assert 'Quick Check Results' in html and 'id="btnPasteCheck"' in html
assert 'Paste &amp; Quick Check' in html
assert 'id="cluesSummary"' in html and 'id="cluesDetails"' in html
assert 'Deep Check' in html and 'Not available in the editor yet' in html
clues=(root/'clues.js').read_text(encoding='utf-8')
assert 'METADATA_SCAN_LIMIT = 8 * 1024 * 1024' in clues
assert 'blob.slice(0, METADATA_SCAN_LIMIT).arrayBuffer()' in clues
assert 'await blob.arrayBuffer()' not in clues, 'C2PA inspection must not copy the entire source blob into memory'
assert 'remoteManifestFetch: false' in clues and 'ocspFetch: false' in clues
assert 'validation_state' in clues and "state !== 'Trusted'" in clues
assert "$('btnPaste').onclick();" not in js, 'Paste & Check AI must not trigger another button'
for f in ('clues.js','vendor/c2pa.js','vendor/c2pa_worker.js','vendor/c2pa_bg.wasm','vendor/C2PA-TRUST-LIST.pem','vendor/C2PA-TSA-TRUST-LIST.pem'):
 assert (root/f).stat().st_size>0, f
assert 'fetch(endpoint' not in js
assert 'sourceType' in js and 'videoUseFrame' in js
for name in ('renderExportBlob','undo','redo','rotateImage','pickerRedacted','validateObjs','openDB','loadImageBlob'):
 assert f'function {name}(' in js,name
print('PASS: static CSP, references, removed obsolete call, preserved edit/export function declarations')

# Isolated AI detector prototype: pinned model, explicit local-only execution.
prototype_html=(root/'prototype/index.html').read_text(encoding='utf-8')
prototype_js=(root/'prototype/prototype.js').read_text(encoding='utf-8')
assert 'TensorFold/detectra-v1/resolve/d8709d3c39aa69ab862748badce0d4a06e90bf4c/model.onnx' in prototype_js
assert '1414b9aafaa01a644ed706224973f09b53a1388282104409862df9893b1b962b' in prototype_js
assert 'crypto.subtle.digest' in prototype_js
assert 'credentials: \'omit\'' in prototype_js
assert 'image bytes are not sent' in prototype_html.lower()
assert 'AI-image detection' in prototype_html or 'Local AI image analysis' in prototype_html
assert 'executionProviders: [attempt.ep]' in prototype_js
assert "attempts.push({ engine: 'WebAssembly (CPU)'" in prototype_js
assert "https://*.hf.co" in prototype_html and "https://*.huggingface.co" in prototype_html
assert "modelBytes = null; // The runtime now owns" in prototype_js
assert "tensor?.dispose?.()" in prototype_js and "value?.dispose?.()" in prototype_js
assert "chunks.length = 0" in prototype_js
assert "MAX_PIXELS = 16000000" in prototype_js and "MAX_RESIZED_PIXELS = 16000000" in prototype_js
assert "Math.floor((resizedW - INPUT_SIZE) / 2)" in prototype_js
assert "getImageData(sx, sy, INPUT_SIZE, INPUT_SIZE)" in prototype_js
assert "maximum 16 megapixels" in prototype_js and "at least 32 × 32 pixels" in prototype_js
assert "resizeDimensions(bitmap);" in prototype_js
assert "const bytes = await readModel(" in prototype_js
assert prototype_js.index("async function loadModel()") < prototype_js.index("async function run()")
assert "if (!selectedFile || !session || busy) return" in prototype_js
assert "typeof OffscreenCanvas === 'function'" in prototype_js
assert "Try the browser's image-element decoder as a compatibility fallback." in prototype_js
assert 'fetch(endpoint' not in prototype_js
print('PASS: prototype uses pinned model revision, checksum verification, local inference, and explicit no-upload UI')

# Detector prototype: one-time model setup and repeatable per-image analysis.
assert 'id="downloadModel"' in prototype_html
assert 'Download model</button>' in prototype_html
assert 'Analyze selected image</button>' in prototype_html
assert 'Download model &amp; analyze' not in prototype_html
assert "function loadModel()" in prototype_js
assert "$('downloadModel').addEventListener('click', loadModel)" in prototype_js
assert "if (!selectedFile || !session || busy) return" in prototype_js
assert "Model ready. Choose an image" in prototype_js
assert "Analysis complete for \"" in prototype_js
assert "Raw model logit" in prototype_js
assert "Math.abs(logit) < 0.05" in prototype_js
assert "$('imageFile').value = ''" in prototype_js
assert "The image was not uploaded." not in prototype_js
print('PASS: detector model setup is separate from repeatable image analysis; results reset per selection and expose raw logits')

assert 'function summaryFor(kind)' in clues
assert 'does not prove the image is AI-generated' in clues
assert 'does not mean the image is human-made' in clues
assert "$('cluesDetails').open = false" in clues
print('PASS: Quick Check uses plain-language explanations and keeps provenance separate from Deep Check')

assert '#preview[hidden]{display:none!important}' in (root/'prototype/prototype.css').read_text(encoding='utf-8')
assert '#imageFile{position:absolute' in (root/'prototype/prototype.css').read_text(encoding='utf-8')
assert "$('preview').removeAttribute('src')" in prototype_js
assert "Preview unavailable in this browser" in prototype_js
print('PASS: hidden preview is not rendered before image selection; file picker is visually de-duplicated and preview failure is handled')
