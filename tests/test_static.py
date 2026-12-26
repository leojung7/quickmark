"""QuickMark source-level regression smoke checks. Run: python tests/test_static.py
These are static checks, not a replacement for browser/device tests.
"""
from pathlib import Path
import re
from html.parser import HTMLParser

HERE=Path(__file__).resolve().parent
ROOT=HERE if (HERE/'index.html').exists() else HERE.parent
class IDs(HTMLParser):
    def __init__(self):
        super().__init__()
        self.ids=[];self.buttons=[];self.arrow_more=False;self.csp=None
        self.nav_depth=0;self.more_depth=0
    def handle_starttag(self,tag,attrs):
        d=dict(attrs)
        if 'id' in d:self.ids.append(d['id'])
        if tag=='nav':
            if d.get('id')=='toolbar':self.nav_depth=1
            elif self.nav_depth:self.nav_depth+=1
        if tag=='div':
            if d.get('id')=='morePanel':self.more_depth=1
            elif self.more_depth:self.more_depth+=1
        if self.nav_depth and tag=='button':self.buttons.append(d.get('id') or d.get('data-t'))
        if self.more_depth and d.get('data-t')=='arrow':self.arrow_more=True
        if tag=='meta' and d.get('http-equiv')=='Content-Security-Policy':self.csp=d.get('content')
    def handle_endtag(self,tag):
        if tag=='nav' and self.nav_depth:self.nav_depth-=1
        if tag=='div' and self.more_depth:self.more_depth-=1

html=(ROOT/'index.html').read_text(encoding='utf-8');js=(ROOT/'app.js').read_text(encoding='utf-8');css=(ROOT/'styles.css').read_text(encoding='utf-8');readme=(ROOT/'README.md').read_text(encoding='utf-8')
p=IDs();p.feed(html)
assert len(p.ids)==len(set(p.ids)), 'Duplicate IDs'
missing=set(re.findall(r"\$\('([^']+)'\)",js))-set(p.ids)
assert not missing, f'Missing referenced IDs: {missing}'
assert p.buttons==['btnAiCheck','select','circle','note','pen','btnMore'],p.buttons
assert p.arrow_more
assert p.csp and "unsafe-inline" not in p.csp.split("style-src")[0] and "connect-src *" not in p.csp and "connect-src http:" not in p.csp
assert p.csp and "script-src 'self'" in p.csp and "connect-src https:" in p.csp
for id in ['videoPickerSheet','videoPickerPlayer','videoFrameSlider','videoUseFrame','emptyVideo','impVideo','btnPasteAi','aiClipboard','aiPasteBox','aiForensic','aiBatchCount','aiVerify','aiReportStatus']:
    assert id in p.ids,id
for text in ['function resetAiState({ keepEndpoint = true } = {})','function closeAllSheets()','aiClose();','closeVideoPicker();','function syncAiHighlight()','function renderExportBlob()','function doDownloadImage()','function openDB()','function rotateImage(','function openPicker()','function pickerRedacted(','function readResponseWithCap(','function importBlob(']:
    assert text in js,text
assert 'More > AI Check' not in readme
assert '#videoPickerPlayer' in css
print('PASS static IDs, toolbar, AI/video/clipboard wiring, CSP, export/annotation function presence')

backend=(ROOT/'server'/'app.py').read_text(encoding='utf-8')
assert 'if not plugin_name:' in backend and 'HTTPException(503' in backend
assert 'QUICKMARK_MODEL_PLUGIN' in backend
assert 'source.format not in ("PNG", "JPEG", "WEBP")' in backend
assert 'pasteAiPending' not in js
assert 'openAiOnSuccess' in js
assert 'aiSourceUserSelected' in js
assert 'ctxbarExplicit' in js
print('PASS backend default 503 source guard, context bar and clipboard regression checks')
