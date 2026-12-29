// AI Check: credential results come only from C2PA verification on this device.
(() => {
  const $ = (id) => document.getElementById(id);
  let token = 0, sdk;
  const METADATA_SCAN_LIMIT = 8 * 1024 * 1024;
  const load = () => sdk || (sdk = (async () => {
    const url = (p) => new URL('vendor/' + p, document.baseURI);
    await new Promise((ok, no) => { const s = document.createElement('script'); s.src = url('c2pa.js'); s.onload = ok; s.onerror = no; document.head.append(s); });
    const pems = await Promise.all(['C2PA-TRUST-LIST.pem', 'C2PA-TSA-TRUST-LIST.pem'].map(async (f) => { const r = await fetch(url(f)); if (!r.ok) throw Error(f); return r.text(); }));
    const c2pa = await C2PA.createC2pa({ wasmSrc: url('c2pa_bg.wasm').href, workerSrc: url('c2pa_worker.js') });
    return { c2pa, anchors: pems.join('\n') };
  })().catch((e) => { sdk = null; throw e; }));

  const ICON = { generated: 'AI', edited: '●', recorded: '●', possible: '⚠', none: '', invalid: '✕', unknown: '○', error: '!', unavailable: '', idle: '', busy: '' };
  const NOTE = 'Copied images and screenshots often lose this information. This does not show the image is real or human-made.';
  const NONE = 'No verifiable AI information found.';
  function summaryFor(kind) {
    const summaries = {
      busy: 'Content & Credentials check is examining this file on your device. This does not inspect the image visually.',
      invalid: 'This file contains Content Credentials, but their digital validation failed. Any AI or editing details below are unverified claims. This does not prove the image is AI-generated.',
      unknown: 'The credential signature is valid, but its signer is not on QuickMark’s trusted list. The claims are therefore not verified as trusted provenance.',
      generated: 'A trusted credential declares that AI generation was involved. This verifies the credential’s declaration, not whether the image depicts a real event.',
      edited: 'A trusted credential declares AI-assisted editing. This describes the recorded editing history, not whether the image itself is truthful.',
      recorded: 'A trusted credential records editing but does not declare AI use. That does not prove AI was never used.',
      possible: 'Some metadata suggests possible AI involvement, but metadata can be changed. Treat this as a clue, not proof.',
      none: 'No verifiable AI provenance information was found. Credentials can be removed when images are copied or shared, so this does not mean the image is human-made.',
      error: 'Content & Credentials check could not complete verification. This result does not tell us whether the image was AI-generated or altered.',
      unavailable: 'The original image file is not available for a credential check. Reimport the original file to continue.',
      idle: 'Choose an image to inspect its Content Credentials and metadata.'
    };
    return summaries[kind] || 'Content & Credentials check reports provenance information found in the file. It does not analyze the image visually.';
  }
  function show(kind, title, rows = {}, why = '') {
    $('cluesStatus').textContent = title;
    $('cluesSummary').textContent = summaryFor(kind);
    $('cluesSheet').dataset.result = $('btnClues').dataset.result = kind;
    $('cluesSheet').setAttribute('aria-busy', String(kind === 'busy'));
    $('cluesBadge').textContent = $('cluesMark').textContent = ICON[kind];
    $('cluesBadge').hidden = !ICON[kind] || kind === 'none';
    $('cluesAgain').hidden = kind === 'busy' || kind === 'idle' || kind === 'unavailable';
    $('cluesReimport').hidden = kind !== 'unavailable';
    $('cluesWhy').textContent = why;
    $('cluesWhy').hidden = !why;
    $('cluesDetails').hidden = kind === 'busy' || kind === 'idle' || kind === 'unavailable' || !Object.keys(rows).length;
    $('cluesDetails').open = false;
    $('cluesRows').replaceChildren(...Object.entries(rows).flatMap(([k, v]) => {
      const x = document.createElement('dt'), y = document.createElement('dd'); x.textContent = k; y.textContent = v; return [x, y];
    }));
  }
  const table = (cred, gen, edit, soft) => ({ 'Content Credentials': cred, 'AI generation': gen, 'AI editing': edit, 'Editing software': soft });
  const NO_RECORD = 'No record in this file';

  // Camera and software names from JPEG EXIF. Anyone can edit these, so they are context only.
  async function exif(blob) {
    const out = {};
    try {
      const v = new DataView(await blob.slice(0, 262144).arrayBuffer());
      if (v.getUint16(0) !== 0xffd8) return out;
      for (let i = 2; i + 10 < v.byteLength && v.getUint8(i) === 0xff; i += 2 + v.getUint16(i + 2)) {
        if (v.getUint16(i) !== 0xffe1 || v.getUint32(i + 4) !== 0x45786966) continue;
        const t = i + 10, le = v.getUint16(t) === 0x4949, d = t + v.getUint32(t + 4, le);
        for (let k = 0, n = v.getUint16(d, le); k < n; k++) {
          const e = d + 2 + k * 12, key = { 271: 'make', 272: 'model', 305: 'software' }[v.getUint16(e, le)];
          if (!key || v.getUint16(e + 2, le) !== 2) continue;
          const len = v.getUint32(e + 4, le), at = len > 4 ? t + v.getUint32(e + 8, le) : e + 8;
          out[key] = new TextDecoder().decode(new Uint8Array(v.buffer, at, Math.min(len, 80))).replace(/\0.*$/s, '').trim();
        }
        break;
      }
    } catch {}
    return out;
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

  function unverified(findings, cred, info = {}) {
    const gen = findings.some((f) => /AI-generat|Generator|source-type|source type/.test(f));
    const soft = findings.some((f) => /Editing/.test(f));
    const camera = [info.make, info.model].filter(Boolean).join(' ');
    const rows = table(cred, gen ? 'Possible (unverified metadata)' : NO_RECORD, NO_RECORD,
      info.software ? info.software + ' (unverified)' : soft ? 'Editing history recorded (unverified)' : NO_RECORD);
    if (camera) rows['Camera'] = camera + ' (unverified, not proof of a real photo)';
    if (findings.length) rows['Found in file'] = findings.join('; ');
    if (gen) show('possible', 'Possible AI involvement (unverified)', rows, 'Metadata can be added or changed by anyone, so this is only a hint.');
    else show('none', NONE, rows, NOTE);
  }

  async function inspect(blob, findings) {
    const mine = ++token;
    let info = {};
    let timer;
    try {
      show('busy', 'Reading image metadata…');
      // Bound memory use: do not allocate a second full-size copy of a large image.
      // Image metadata and C2PA container markers are expected near the file header.
      const prefix = await blob.slice(0, METADATA_SCAN_LIMIT).arrayBuffer();
      const text = new TextDecoder('latin1').decode(prefix);
      info = await exif(blob);
      if (mine !== token) return false;
      if (!/c2pa/i.test(text)) {
        unverified(findings, 'No C2PA marker in the first 8 MB', info);
        return true;
      }
      show('busy', 'Checking Content Credentials…');
      // A stuck download or worker must not leave the spinner running
      const limit = new Promise((_, no) => { timer = setTimeout(() => { sdk = null; no(Error('timeout')); }, 60000); });
      const { c2pa, anchors } = await Promise.race([load(), limit]);
      const reader = await Promise.race([limit, C2PA.Reader.fromBlob(c2pa, blob.type, blob, new C2PA.Context({
        verify: { verifyTrust: true, remoteManifestFetch: false, ocspFetch: false },
        trust: { trustAnchors: anchors }
      }))]);
      if (!reader) { if (mine !== token) return false; unverified(findings, 'No readable credential in this file', info); return true; }
      let store;
      try { store = await Promise.race([reader.manifestStore(), limit]); } finally { reader.free().catch(() => {}); }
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
      show('error', 'Check unsuccessful. Verification could not be completed.', table('Not verified', 'Not checked', 'Not checked', 'Not checked'),
        'This says nothing about whether the image was altered. Check your connection, then tap Check again.');
    } finally { clearTimeout(timer); }
    return true;
  }
  window.QMClues = {
    inspect,
    reset: () => { ++token; show('idle', 'No image to check.'); },
    unavailable: () => { ++token; show('unavailable', 'Original image unavailable. Reimport the original file to check its credentials.'); }
  };
})();
