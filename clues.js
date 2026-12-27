// AI Clues: credential results come only from C2PA verification on this device.
(() => {
  const $ = (id) => document.getElementById(id);
  let token = 0, sdk;
  const load = () => sdk || (sdk = (async () => {
    const url = (p) => new URL('vendor/' + p, document.baseURI);
    await new Promise((ok, no) => { const s = document.createElement('script'); s.src = url('c2pa.js'); s.onload = ok; s.onerror = no; document.head.append(s); });
    const pems = await Promise.all(['C2PA-TRUST-LIST.pem', 'C2PA-TSA-TRUST-LIST.pem'].map(async (f) => { const r = await fetch(url(f)); if (!r.ok) throw Error(f); return r.text(); }));
    const c2pa = await C2PA.createC2pa({ wasmSrc: url('c2pa_bg.wasm').href, workerSrc: url('c2pa_worker.js') });
    return { c2pa, anchors: pems.join('\n') };
  })().catch((e) => { sdk = null; throw e; }));

  const ICON = { generated: 'AI', edited: '●', recorded: '●', possible: '⚠', none: '?', invalid: '✕', unknown: '○', error: '!' };
  function show(kind, title, rows = {}) {
    $('cluesStatus').textContent = title;
    $('cluesSheet').dataset.result = $('btnClues').dataset.result = kind;
    $('cluesBadge').textContent = ICON[kind];
    $('cluesBadge').hidden = kind === 'none';
    $('cluesMark').textContent = ICON[kind];
    $('cluesRows').replaceChildren(...Object.entries(rows).flatMap(([k, v]) => {
      const a = document.createElement('dt'), b = document.createElement('dd'); a.textContent = k; b.textContent = v; return [a, b];
    }));
  }

  // Reads what the credential says. Only call it "verified" for a Trusted store.
  function read(store) {
    const all = Object.entries(store.manifests || {});
    const software = new Set(); let generated = false, aiEdited = false, edited = false;
    for (const [name, m] of all) {
      for (const g of m.claim_generator_info || []) if (g.name) software.add(g.name);
      for (const a of m.assertions || []) {
        if (!/^c2pa\.actions/.test(a.label)) continue;
        for (const act of a.data?.actions || []) {
          const type = act.digitalSourceType || '', agent = act.softwareAgent?.name || act.softwareAgent;
          if (typeof agent === 'string') software.add(agent);
          if (!['c2pa.created', 'c2pa.opened'].includes(act.action)) edited = true;
          if (/compositeWithTrainedAlgorithmicMedia$/.test(type)) aiEdited = true;
          else if (/trainedAlgorithmicMedia$/i.test(type)) {
            if (act.action === 'c2pa.created' && name === store.active_manifest) generated = true; else aiEdited = true;
          }
        }
      }
    }
    return { generated, aiEdited, edited, software: [...software].join(', ') || 'Not recorded' };
  }

  function unverified(findings, note) {
    const ai = findings.some((f) => /AI|Generator/.test(f) && !/Editing/.test(f));
    const editing = findings.some((f) => /Editing/.test(f));
    const rows = {
      'AI use': ai ? 'Possible (unverified metadata)' : 'Unknown',
      Editing: editing ? 'Recorded in metadata (unverified)' : 'Unknown',
      Software: editing ? 'See details (unverified)' : 'Unknown',
      Credentials: note
    };
    if (findings.length) rows.Details = findings.join('; ');
    if (ai) show('possible', 'Possible AI involvement (unverified)', rows);
    else show('none', 'No clues found. Cannot tell whether the image is AI-generated, edited or original', rows);
  }

  async function inspect(blob, findings) {
    const mine = ++token;
    if (!blob) return show('none', 'No clues found. Cannot tell whether the image is AI-generated, edited or original', { Credentials: 'Original file unavailable. Import it again to check.' });
    show('none', 'Checking the original file on this device…');
    try {
      // Cheap byte search first, so the large verifier only loads when needed.
      const text = new TextDecoder('latin1').decode(await blob.arrayBuffer());
      if (!/c2pa/.test(text)) { if (mine === token) unverified(findings, 'None found in this file'); return; }
      const { c2pa, anchors } = await load();
      const reader = await C2PA.Reader.fromBlob(c2pa, blob.type, blob, new C2PA.Context({
        verify: { verifyTrust: true, remoteManifestFetch: false, ocspFetch: false },
        trust: { trustAnchors: anchors }
      }));
      if (!reader) { if (mine === token) unverified(findings, 'No readable credential in this file'); return; }
      const store = await reader.manifestStore(); await reader.free();
      if (mine !== token) return;
      const r = read(store), state = store.validation_state;
      const ai = r.generated ? 'AI-generated' : r.aiEdited ? 'AI-edited' : 'No AI use disclosed';
      if (state !== 'Trusted') {
        const bad = state !== 'Valid';
        return show(bad ? 'invalid' : 'unknown', bad ? 'Credential altered or invalid' : 'Signer not recognized', {
          'AI use': ai + ' (claimed, not verified)', Editing: (r.edited ? 'Recorded' : 'None listed') + ' (claimed, not verified)',
          Software: r.software + ' (claimed)', Credentials: bad ? 'Failed validation' : 'Signature matches the file, but the signer is not on the trust list'
        });
      }
      const rows = { 'AI use': ai, Editing: r.edited || r.aiEdited ? 'Recorded' : 'None listed', Software: r.software, Credentials: 'Valid and trusted' };
      if (r.generated) show('generated', 'Credential says AI-generated', rows);
      else if (r.aiEdited) show('edited', 'Credential says AI-edited', rows);
      else if (r.edited) show('recorded', 'Editing recorded. No AI use disclosed', rows);
      else { show('none', 'No clues found. Cannot tell whether the image is AI-generated, edited or original', rows); $('cluesBadge').hidden = true; }
    } catch (e) {
      console.warn('AI Clues', e);
      if (mine === token) show('error', 'Credential check could not be completed', { Credentials: 'A credential may be present but was not verified. Check your connection and import again.' });
    }
  }
  window.QMClues = { inspect, reset: () => { ++token; show('none', 'Import an image to check its original file.'); } };
})();
