"""QuickMark source-level regression smoke checks. Run: python tests/test_static.py
These are static checks, not a replacement for browser/device tests.
"""
from pathlib import Path
import re
from html.parser import HTMLParser

HERE=Path(__file__).resolve().parent
ROOT=HERE if (HERE/'index.html').exists() else HERE.parent
class IDs(HTMLParser):
    def __init__(self): super().__init__(); self.ids=[];self.buttons=[];self.in_toolbar=False;self.more=False;self.arrow_more=False;self.csp=None
    def handle_starttag(self,tag,attrs):
        d=dict(attrs)
        if 'id' in d:self.ids.append(d['id'])
        if tag=='nav' and d.get('id')=='toolbar':self.in_toolbar=True
        if tag=='div' and d.get('id')=='morePanel':self.more=True
        if self.in_toolbar and tag=='button':self.buttons.append(d.get('id') or d.get('data-t'))
        if self.more and d.get('data-t')=='arrow':self.arrow_more=True
        if tag=='meta' and d.get('http-equiv')=='Content-Security-Policy':self.csp=d.get('content')
    def handle_endtag(self,tag):
        if tag=='nav':self.in_toolbar=False

html=(ROOT/'index.html').read_text();js=(ROOT/'app.js').read_text();css=(ROOT/'styles.css').read_text();readme=(ROOT/'README.md').read_text()
p=IDs();p.feed(html)
assert len(p.ids)==len(set(p.ids)), 'Duplicate IDs'
missing=set(re.findall(r"\$\('([^']+)'\)",js))-set(p.ids)
assert not missing, f'Missing referenced IDs: {missing}'
assert p.buttons==['btnAiCheck','select','circle','note','pen','btnMore'],p.buttons
assert p.arrow_more
assert p.csp and "script-src 'self'" in p.csp and "connect-src https:" in p.csp
for id in ['videoPickerSheet','videoPickerPlayer','videoFrameSlider','videoUseFrame','emptyVideo','impVideo','btnPasteAi','aiClipboard','aiPasteBox','aiForensic','aiBatchCount','aiVerify','aiReportStatus']:
    assert id in p.ids,id
for text in ['function resetAiState({ keepEndpoint = true } = {})','function closeAllSheets()','aiClose();','closeVideoPicker();','function syncAiHighlight()','function renderExportBlob()','function doDownloadImage()','function openDB()','function rotateImage(','function openPicker()','function pickerRedacted(','function readResponseWithCap(','function importBlob(']:
    assert text in js,text
assert 'More > AI Check' not in readme
assert '#videoPickerPlayer' in css
print('PASS static IDs, toolbar, AI/video/clipboard wiring, CSP, export/annotation function presence')
