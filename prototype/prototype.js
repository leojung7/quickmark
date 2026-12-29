(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const MODEL_URL = 'https://huggingface.co/TensorFold/detectra-v1/resolve/d8709d3c39aa69ab862748badce0d4a06e90bf4c/model.onnx?download=true';
  const MODEL_SHA256 = '1414b9aafaa01a644ed706224973f09b53a1388282104409862df9893b1b962b';
  const MODEL_BYTES = 43684258;
  const CACHE_NAME = 'quickmark-detectra-prototype-v1';
  const ORT_VERSION = '1.20.1';
  const INPUT_SIZE = 384, RESIZE_EDGE = 440;
  const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];
  const MAX_IMAGE_BYTES = 40 * 1024 * 1024, MAX_PIXELS = 16000000, MAX_RESIZED_PIXELS = 16000000;
  let selectedFile = null, previewUrl = null, modelBytes = null, session = null;
  let ortBundle = null, aborter = null, busy = false;

  function status(message) { $('status').textContent = message; }
  function setBusy(value) {
    busy = value;
    $('downloadModel').disabled = value || !!session;
    $('analyze').disabled = value || !selectedFile || !session;
    $('imageFile').disabled = value;
    $('cancel').hidden = !value || !aborter;
  }
  function updateModelState(message) {
    $('modelState').textContent = message;
    $('downloadModel').textContent = session ? 'Model ready' : 'Download model';
    $('downloadModel').disabled = busy || !!session;
    $('analyze').disabled = busy || !selectedFile || !session;
  }
  function hex(buffer) {
    return [...new Uint8Array(buffer)].map((v) => v.toString(16).padStart(2, '0')).join('');
  }
  async function sha256(buffer) {
    if (!crypto.subtle) throw new Error('Secure browser cryptography is unavailable. Open this page over HTTPS.');
    return hex(await crypto.subtle.digest('SHA-256', buffer));
  }
  async function loadOrt(bundle) {
    if (window.ort && ortBundle === bundle) return window.ort;
    if (window.ort) {
      window.ort = undefined;
      ortBundle = null;
    }
    status('Loading the ONNX browser runtime…');
    await new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@' + ORT_VERSION + '/dist/' + bundle;
      s.onload = resolve;
      s.onerror = () => reject(new Error('Could not load the ONNX browser runtime.'));
      document.head.append(s);
    });
    if (!window.ort) throw new Error('ONNX Runtime did not initialize.');
    window.ort.env.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@' + ORT_VERSION + '/dist/';
    window.ort.env.wasm.numThreads = 1;
    window.ort.env.wasm.proxy = false;
    ortBundle = bundle;
    return window.ort;
  }
  async function readModel(onProgress) {
    if (modelBytes) return modelBytes;
    let cache;
    try {
      cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(MODEL_URL);
      if (cached) {
        const buf = await cached.arrayBuffer();
        if (await sha256(buf) === MODEL_SHA256) {
          modelBytes = buf;
          onProgress(100, 'Using the verified model already cached in this browser.');
          return buf;
        }
        await cache.delete(MODEL_URL);
      }
    } catch { /* Browser storage may be unavailable; download without caching. */ }

    status('Downloading the model (about 43.7 MB)…');
    aborter = new AbortController();
    $('cancel').hidden = false;
    const response = await fetch(MODEL_URL, { signal: aborter.signal, credentials: 'omit', mode: 'cors' });
    if (!response.ok || !response.body) throw new Error('Model download failed (HTTP ' + response.status + ').');
    const total = Number(response.headers.get('content-length')) || MODEL_BYTES;
    const reader = response.body.getReader(), chunks = [];
    let received = 0;
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        chunks.push(part.value);
        received += part.value.byteLength;
        onProgress(Math.min(99, received / total * 100), 'Downloaded ' + (received / 1048576).toFixed(1) + ' / ' + (total / 1048576).toFixed(1) + ' MiB…');
      }
    } catch (e) {
      await reader.cancel().catch(() => {});
      throw e;
    } finally {
      aborter = null;
      $('cancel').hidden = true;
    }
    const blob = new Blob(chunks, { type: 'application/octet-stream' });
    chunks.length = 0;
    if (blob.size !== MODEL_BYTES) throw new Error('Model size check failed. Expected ' + MODEL_BYTES + ' bytes, received ' + blob.size + '.');
    const buf = await blob.arrayBuffer();
    status('Verifying the model download…');
    const actual = await sha256(buf);
    if (actual !== MODEL_SHA256) throw new Error('Model SHA-256 verification failed. The downloaded file will not be used.');
    try { if (cache) await cache.put(MODEL_URL, new Response(blob, { headers: { 'content-type': 'application/octet-stream' } })); } catch {}
    modelBytes = buf;
    onProgress(100, 'Model downloaded and checksum verified.');
    return buf;
  }
  async function createSession(bytes) {
    const attempts = [];
    if ('gpu' in navigator) attempts.push({ engine: 'WebGPU', bundle: 'ort.webgpu.min.js', ep: 'webgpu' });
    attempts.push({ engine: 'WebAssembly (CPU)', bundle: 'ort.wasm.min.js', ep: 'wasm' });
    let lastError;
    for (const attempt of attempts) {
      try {
        const ort = await loadOrt(attempt.bundle);
        status('Starting the model on ' + attempt.engine + '…');
        const next = await ort.InferenceSession.create(bytes, {
          executionProviders: [attempt.ep],
          graphOptimizationLevel: 'all',
          executionMode: 'sequential'
        });
        return { session: next, engine: attempt.engine, ort };
      } catch (e) {
        lastError = e;
        console.warn('QuickMark prototype backend failed:', attempt.engine, e);
      }
    }
    throw new Error('Neither WebGPU nor WebAssembly could start this model. ' + (lastError?.message || ''));
  }
  async function decodeImage(file) {
    if (typeof createImageBitmap === 'function') {
      try { return await createImageBitmap(file, { colorSpaceConversion: 'none' }); }
      catch { /* Try the browser's image-element decoder as a compatibility fallback. */ }
    }
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return img;
    } finally { URL.revokeObjectURL(url); }
  }
  function resizeDimensions(bitmap) {
    const w0 = bitmap.width, h0 = bitmap.height;
    if (w0 < 32 || h0 < 32) throw new Error('Choose an image at least 32 × 32 pixels.');
    if (w0 * h0 > MAX_PIXELS) {
      throw new Error('Image dimensions are too large for this prototype (maximum 16 megapixels).');
    }
    const scale = RESIZE_EDGE / Math.min(w0, h0);
    const resizedW = Math.max(INPUT_SIZE, Math.round(w0 * scale));
    const resizedH = Math.max(INPUT_SIZE, Math.round(h0 * scale));
    if (resizedW * resizedH > MAX_RESIZED_PIXELS) {
      throw new Error('This image has an extreme aspect ratio and is too large to resize safely in this browser.');
    }
    return { resizedW, resizedH };
  }

  function preprocess(bitmap, ort) {
    const { resizedW, resizedH } = resizeDimensions(bitmap);
    // Match the model's reference transform: resize the shortest edge to 440
    // first, then take a centered 384px crop from that resized image.
    const canvas = typeof OffscreenCanvas === 'function'
      ? new OffscreenCanvas(resizedW, resizedH)
      : Object.assign(document.createElement('canvas'), { width: resizedW, height: resizedH });
    let pixels;
    try {
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('Canvas image processing is unavailable.');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, 0, 0, resizedW, resizedH);
      const sx = Math.floor((resizedW - INPUT_SIZE) / 2);
      const sy = Math.floor((resizedH - INPUT_SIZE) / 2);
      pixels = ctx.getImageData(sx, sy, INPUT_SIZE, INPUT_SIZE).data;
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }

    const plane = INPUT_SIZE * INPUT_SIZE, values = new Float32Array(3 * plane);
    for (let i = 0; i < plane; i++) {
      values[i] = (pixels[i * 4] / 255 - MEAN[0]) / STD[0];
      values[plane + i] = (pixels[i * 4 + 1] / 255 - MEAN[1]) / STD[1];
      values[2 * plane + i] = (pixels[i * 4 + 2] / 255 - MEAN[2]) / STD[2];
    }
    return new ort.Tensor('float32', values, [1, 3, INPUT_SIZE, INPUT_SIZE]);
  }
  async function loadModel() {
    if (session || busy) return;
    setBusy(true);
    $('progress').hidden = false;
    $('progress').value = 0;
    try {
      const bytes = await readModel((p, message) => {
        $('progress').value = p;
        status(message);
      });
      const ready = await createSession(bytes);
      session = ready.session;
      modelBytes = null; // The runtime now owns the initialized model; release the download buffer.
      window.qmDetectorEngine = ready.engine;
      window.qmOrt = ready.ort;
      updateModelState('Model loaded and ready. You can now analyze multiple images.');
      status('Model ready. Choose an image, then press Analyze selected image.');
    } catch (e) {
      console.error(e);
      status(e.name === 'AbortError' ? 'Model download cancelled.' : (e.message || 'Model setup failed.'));
      updateModelState('Model is not loaded. You can retry the download.');
    } finally {
      aborter = null;
      $('progress').hidden = true;
      setBusy(false);
    }
  }
  async function run() {
    if (!selectedFile || !session || busy) return;
    if (selectedFile.size > MAX_IMAGE_BYTES) {
      status('Choose an image smaller than 40 MB.');
      return;
    }
    const analyzedFile = selectedFile;
    setBusy(true);
    $('progress').hidden = true;
    $('resultPanel').hidden = true;
    try {
      status('Preparing the selected image locally…');
      let bitmap, tensor, output, score, logit, elapsed;
      try {
        bitmap = await decodeImage(analyzedFile);
        resizeDimensions(bitmap);
        tensor = preprocess(bitmap, window.qmOrt);
        if (typeof bitmap.close === 'function') bitmap.close();
        bitmap = null;
        status('Analyzing locally…');
        const started = performance.now();
        output = await session.run({ [session.inputNames[0]]: tensor });
        elapsed = Math.round(performance.now() - started);
        const outputTensor = output[session.outputNames[0]];
        if (!outputTensor || !outputTensor.data || outputTensor.data.length < 1) {
          throw new Error('The model returned an empty output tensor.');
        }
        logit = Number(outputTensor.data[0]);
        score = 1 / (1 + Math.exp(-logit));
        if (!Number.isFinite(logit) || !Number.isFinite(score)) {
          throw new Error('The model returned an invalid result.');
        }
      } finally {
        try { tensor?.dispose?.(); } catch {}
        if (output) {
          for (const value of Object.values(output)) {
            try { value?.dispose?.(); } catch {}
          }
        }
        if (bitmap && typeof bitmap.close === 'function') bitmap.close();
      }
      $('resultScore').textContent = 'Detector output: ' + (score * 100).toFixed(1) + ' / 100';
      $('resultExplanation').textContent = Math.abs(logit) < 0.05
        ? 'The model returned a value very close to its midpoint for this image. Since you are seeing similar scores across different images, this may indicate that the model or browser preprocessing is not behaving as expected. Do not interpret this as a meaningful authenticity result.'
        : 'This is the model output transformed for display. It is not a calibrated probability or a reliable authenticity verdict.';
      const rows = [
        ['Image analyzed', analyzedFile.name],
        ['Raw model logit', logit.toFixed(6)],
        ['Execution engine', window.qmDetectorEngine],
        ['Model', 'Detectra v3 · ViT-S/16 · 384 px · fp16 ONNX'],
        ['Model file', '43,684,258 bytes · SHA-256 verified'],
        ['Inference time', elapsed + ' ms (excludes download and startup)'],
        ['Output tensor', session.outputNames[0] + ' · first value used']
      ];
      $('details').replaceChildren(...rows.flatMap(([k,v]) => {
        const dt = document.createElement('dt'), dd = document.createElement('dd');
        dt.textContent = k; dd.textContent = v; return [dt,dd];
      }));
      $('resultPanel').hidden = false;
      status('Analysis complete for "' + analyzedFile.name + '". Processed on this device; image not uploaded.');
    } catch (e) {
      console.error(e);
      status(e.name === 'AbortError' ? 'Analysis cancelled.' : (e.message || 'Analysis failed.'));
    } finally {
      setBusy(false);
    }
  }
  $('imageFile').addEventListener('change', () => {
    const file = $('imageFile').files?.[0] || null;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
    selectedFile = null;
    $('preview').hidden = true;
    $('preview').removeAttribute('src');
    $('fileInfo').textContent = 'No image selected.';
    $('resultPanel').hidden = true;
    $('resultScore').textContent = '';
    $('resultExplanation').textContent = '';
    if (!file) {
      status(session ? 'No image selected. Choose an image to analyze.' : 'Choose an image, then download the model.');
      $('analyze').disabled = true;
      return;
    }
    if (!/^image\/(jpeg|png|webp|avif|heic|heif)$/i.test(file.type) || file.size === 0) {
      status('That file is not a supported image. Choose a JPEG, PNG, WebP, AVIF or HEIC image.');
      $('analyze').disabled = true;
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      status('This image is larger than the 40 MB prototype limit.');
      $('analyze').disabled = true;
      return;
    }
    selectedFile = file;
    previewUrl = URL.createObjectURL(file);
    $('preview').onerror = () => {
      $('preview').hidden = true;
      $('fileInfo').textContent = file.name + ' · Preview unavailable in this browser; the original file can still be analyzed locally.';
    };
    $('preview').onload = () => { $('preview').hidden = false; };
    $('preview').src = previewUrl;
    $('fileInfo').textContent = file.name + ' · ' + (file.size / 1048576).toFixed(2) + ' MiB';
    $('analyze').disabled = !session;
    status(session ? 'New image selected. Press Analyze selected image.' : 'Image selected. Download the model once to enable analysis.');
    $('imageFile').value = ''; // Allow selecting the same file again and still reset the previous result.
  });
  $('downloadModel').addEventListener('click', loadModel);
  $('analyze').addEventListener('click', run);
  updateModelState('Model not loaded in this page yet.');
  $('cancel').addEventListener('click', () => { if (aborter) aborter.abort(); });
  $('preview').addEventListener('error', () => { $('preview').hidden = true; });
  addEventListener('pagehide', () => {
    if (aborter) aborter.abort();
    if (session) { session.release().catch(() => {}); session = null; }
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    modelBytes = null;
  });
})();
