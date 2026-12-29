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
assert 'AI Check Results' in html and 'id="btnPasteCheck"' in html
assert 'Paste &amp; AI Check' in html
assert 'id="cluesSummary"' in html and 'id="cluesDetails"' in html
assert 'Visual AI Detection' in html and 'Optional analysis of image pixels' in html
clues=(root/'clues.js').read_text(encoding='utf-8')
assert 'at < blob.size' in clues, 'credential scan must cover the whole file'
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


detector=(root/'detector.js').read_text(encoding='utf-8')
assert 'TensorFold/detectra-v1/resolve/d8709d3c39aa69ab862748badce0d4a06e90bf4c/model.onnx' in detector
assert '1414b9aafaa01a644ed706224973f09b53a1388282104409862df9893b1b962b' in detector
assert 'crypto.subtle.digest' in detector and "credentials:'omit'" in detector
assert 'quickmark-detectra-production-v1' in detector
assert 'window.QMDetector' in detector and 'function setImage' in detector
assert 'not a validated probability' in detector and 'image not uploaded' in detector
assert "window.QMDetector?.setImage(blob" in js
assert "window.QMDetector?.setImage(null)" in js
assert 'id="visualAiDownload"' in html and 'id="visualAiAnalyze"' in html
assert 'id="visualAiMeter"' in html and 'LOWER AI SIGNAL' in html and 'HIGHER AI SIGNAL' in html
assert 'id="visualAiSummary"' in html
assert 'class="visual-ai-caution"' in html and 'role="note"' in html
assert 'A low score does not prove the image is real.' in html
assert '.visual-ai-caution' in css and '#fff7e6' in css
assert 'id="cluesNewFile"' in html and 'id="cluesPasteNew"' in html
assert 'Upload new image' in html and 'Paste new image' in html
assert "$('cluesPasteNew').onclick" in js and "$('cluesNewFile').onchange" in js
assert 'emptyImport.pasteImage(true)' in js
assert 'Inconclusive — the model output is near the middle' in detector
assert 'Lower AI-detector signal — AI-generated images can sometimes score this low.' in detector
assert 'Gemini' not in detector
assert 'Higher AI-detector signal' in detector
assert 'id="visualAiTitle"' in html and 'aria-labelledby="visualAiTitle"' in html
assert 'visual-ai-check-heading' in html and 'visual-ai-check-actions' in html
assert 'detector.js' in html and 'cdn.jsdelivr.net' not in html and 'cdn.jsdelivr.net' not in detector
for f in ('ort.wasm.min.js','ort.webgpu.min.js','ort-wasm-simd-threaded.wasm','ort-wasm-simd-threaded.jsep.wasm'):
 assert (root/'vendor/ort'/f).stat().st_size>0, f
print('PASS: production Visual AI Detection uses pinned checksum-verified model, explicit opt-in, local-only inference, and separates provenance from detector estimates')
