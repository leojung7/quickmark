from pathlib import Path
from html.parser import HTMLParser
import re
root=Path(__file__).resolve().parent.parent
html=(root/'index.html').read_text(encoding='utf-8')
js=(root/'app.js').read_text(encoding='utf-8')
css=(root/'styles.css').read_text(encoding='utf-8')
class IDs(HTMLParser):
 def __init__(self): super().__init__();self.ids=[]
 def handle_starttag(self,tag,attrs):
  d=dict(attrs)
  if 'id' in d:self.ids.append(d['id'])
p=IDs();p.feed(html)
assert len(p.ids)==len(set(p.ids))
assert not (set(re.findall(r"\$\('([^']+)'\)",js))-set(p.ids))
for obsolete in ('aiEndpoint','aiVerify','aiSheet','btnAiCheck','btnPasteAi','aiAnalyzeOne'):
 assert obsolete not in js and obsolete not in html, obsolete
for required in ('cluesSheet','btnClues','videoTimeInput','videoTimeGo','videoFrameSlider','videoUseFrame','btnExport','btnClearEdits'):
 assert required in p.ids,required
assert 'closeAllSheets(opts.sourceInfo?.sourceType' in js
assert 'if (!keepVideo) closeVideoPicker()' in js
assert 'fetch(endpoint' not in js
assert 'connect-src https:' in html and "script-src 'self'" in html
assert '#topbar .export-btn' in css
print('PASS: static references, cleanup, video lifetime, CSP, toolbar and export presence')
