// AI Check: credential results come only from C2PA verification on this device.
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

  const ICON = { generated: 'AI', edited: '●', recorded: '●', possible: '⚠', none: '?', invalid: '✕', unknown: '○', error: '!', unavailable: '?', idle: '', busy: '' };
  const NOTE = 'Copied images and screenshots often lose this information. This does not show the image is real or human-made.';
  const NONE = 'No verifiable AI information found.';
  function show(kind, title, rows = {}, why = '') {
    $('cluesStatus').textContent = title;
    $('cluesSheet').dataset.result = $('btnClues').dataset.result = kind;
    $('cluesSheet').setAttribute('aria-busy', String(kind === 'busy'));
    $('cluesBadge').textContent = $('cluesMark').textContent = ICON[kind];
    $('cluesBadge').hidden = !ICON[kind] || kind === 'none';
    $('cluesAgain').hidden = kind === 'busy' || kind === 'idle' || kind === 'unavailable';
    $('cluesReimport').hidden = kind !== 'unavailable';
    $('cluesWhy').textContent = why;
    $('cluesRows').replaceChildren(...Object.entries(rows).flatMap(([k, v]) => {
      const x = document.createElement('dt'), y = document.createElement('dd'); x.textContent = k; y.textContent = v; return [x, y];
    }));
  }
  const table = (cred, gen, edit, soft) => ({ 'Content Credentials': cred, 'AI generation': gen, 'AI editing': edit, 'Editing software': soft });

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

  function unverified(findings, cred) {
    const gen = findings.some((f) => /AI-generat|Generator|source-type|source type/.test(f));
    const soft = findings.some((f) => /Editing/.test(f));
    const rows = table(cred, gen ? 'Possible (unverified metadata)' : 'Unknown', 'Unknown', soft ? 'Editing software or history recorded (unverified)' : 'Unknown');
    if (findings.length) rows['Found in file'] = findings.join('; ');
    if (gen) show('possible', 'Possible AI involvement (unverified)', rows, 'Metadata can be added or changed by anyone, so this is only a hint.');
    else show('none', NONE, rows, NOTE);
  }

  async function inspect(blob, findings) {
    const mine = ++token;
    try {
      show('busy', 'Reading image metadata…');
      const text = new TextDecoder('latin1').decode(await blob.arrayBuffer());
      if (mine !== token) return false;
      if (!/c2pa/.test(text)) { unverified(findings, 'None found in this file'); return true; }
      show('busy', 'Checking Content Credentials…');
      const { c2pa, anchors } = await load();
      const reader = await C2PA.Reader.fromBlob(c2pa, blob.type, blob, new C2PA.Context({
        verify: { verifyTrust: true, remoteManifestFetch: false, ocspFetch: false },
        trust: { trustAnchors: anchors }
      }));
      if (!reader) { if (mine !== token) return false; unverified(findings, 'No readable credential in this file'); return true; }
      let store;
      try { store = await reader.manifestStore(); } finally { await reader.free(); }
      if (mine !== token) return false;
      const r = read(store), state = store.validation_state;
      const gen = r.generated ? 'Declared' : 'Not declared', edit = r.aiEdited ? 'Declared' : 'Not declared';
      if (state !== 'Trusted') {
        const bad = state !== 'Valid';
        const claim = (v) => v + ' (claimed, not verified)';
        show(bad ? 'invalid' : 'unknown', bad ? 'Credential invalid or altered.' : 'Content Credentials found, but the signer is not trusted.',
          table(bad ? 'Failed validation' : 'Signature valid, signer not on the trust list', claim(gen), claim(edit), r.software + ' (claimed)'),
          bad ? 'The credential did not pass validation, so its statements cannot be relied on.' : 'The signature matches the file, but who signed it is not recognized.');
        return true;
      }
      const rows = table('Valid and trusted', gen, edit, r.software);
      const why = 'This is what a trusted signer declared. It does not independently prove every claim about the image.';
      if (r.generated) show('generated', 'Verified credential declares AI generation', rows, why);
      else if (r.aiEdited) show('edited', 'Verified credential declares AI-assisted editing', rows, why);
      else if (r.edited) show('recorded', 'Verified credential records editing without disclosed AI use', rows, why);
      else show('none', NONE, rows, why + ' ' + NOTE);
    } catch (e) {
      console.warn('AI Check', e);
      if (mine !== token) return false;
      show('error', 'Check unsuccessful. Verification could not be completed.', table('Not verified', 'Unknown', 'Unknown', 'Unknown'),
        'This says nothing about whether the image was altered. Check your connection, then tap Check again.');
    }
    return true;
  }
  window.QMClues = {
    inspect,
    reset: () => { ++token; show('idle', 'No image to check.'); },
    unavailable: () => { ++token; show('unavailable', 'Original image unavailable. Reimport the original file to check its credentials.'); }
  };
})();
