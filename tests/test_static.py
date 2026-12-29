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
