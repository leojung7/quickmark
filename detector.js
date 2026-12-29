(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const MODEL_URL = 'https://huggingface.co/TensorFold/detectra-v1/resolve/d8709d3c39aa69ab862748badce0d4a06e90bf4c/model.onnx?download=true';
  const MODEL_SHA256 = '1414b9aafaa01a644ed706224973f09b53a1388282104409862df9893b1b962b';
  const MODEL_BYTES = 43684258;
  const CACHE_NAME = 'quickmark-detectra-production-v1';
  const ORT_VERSION = '1.20.1';
  const INPUT_SIZE = 384, RESIZE_EDGE = 440;
  const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];
  const MAX_IMAGE_BYTES = 40 * 1024 * 1024, MAX_PIXELS = 16000000, MAX_RESIZED_PIXELS = 16000000;
  let modelBytes = null, session = null, ortBundle = null, ort = null;
  let aborter = null, busy = false, imageBlob = null, imageName = 'Imported image';
  const status = (s) => { $('visualAiStatus').textContent = s; };
  const modelState = (s) => { $('visualAiModelState').textContent = s; };
  function controls() {
    $('visualAiDownload').disabled = busy || !!session;
    $('visualAiDownload').textContent = session ? 'Model ready' : 'Download model (43.7 MB)';
    $('visualAiAnalyze').disabled = busy || !session || !imageBlob;
    $('visualAiCancel').hidden = !aborter;
  }
  function hex(buffer) { return [...new Uint8Array(buffer)].map(v => v.toString(16).padStart(2,'0')).join(''); }
  async function sha256(buffer) {
    if (!crypto.subtle) throw new Error('Secure browser cryptography is unavailable. Open QuickMark over HTTPS.');
    return hex(await crypto.subtle.digest('SHA-256', buffer));
  }
  async function loadOrt(bundle) {
    if (window.ort && ortBundle === bundle) return window.ort;
    if (window.ort) { window.ort = undefined; ortBundle = null; }
    await new Promise((resolve,reject) => {
      const s = document.createElement('script');
      s.src = new URL('vendor/ort/' + bundle, document.baseURI).href;
      s.onload = resolve;
      s.onerror = () => reject(new Error('Could not load the on-device inference runtime.'));
      document.head.append(s);
    });
    if (!window.ort) throw new Error('The inference runtime did not initialize.');
    window.ort.env.wasm.wasmPaths = new URL('vendor/ort/', document.baseURI).href;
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
        if (buf.byteLength === MODEL_BYTES && await sha256(buf) === MODEL_SHA256) {
          modelBytes = buf; onProgress(100,'Using the checksum-verified model cached in this browser.'); return buf;
        }
        await cache.delete(MODEL_URL);
      }
    } catch {}
    aborter = new AbortController(); controls();
    const response = await fetch(MODEL_URL,{signal:aborter.signal,credentials:'omit',mode:'cors'});
    if (!response.ok || !response.body) throw new Error('Model download failed (HTTP '+response.status+').');
    const total = Number(response.headers.get('content-length')) || MODEL_BYTES;
    const reader = response.body.getReader(), chunks = []; let received = 0;
    try {
      for (;;) {
        const part = await reader.read(); if (part.done) break;
        chunks.push(part.value); received += part.value.byteLength;
        onProgress(Math.min(99,received/total*100),'Downloading model: '+(received/1048576).toFixed(1)+' / '+(total/1048576).toFixed(1)+' MiB');
      }
    } catch(e) { await reader.cancel().catch(()=>{}); throw e; }
    finally { aborter = null; controls(); }
    const blob = new Blob(chunks,{type:'application/octet-stream'}); chunks.length = 0;
    if (blob.size !== MODEL_BYTES) throw new Error('Model size verification failed. Expected '+MODEL_BYTES+' bytes, received '+blob.size+'.');
    const buf = await blob.arrayBuffer();
    if (await sha256(buf) !== MODEL_SHA256) throw new Error('Model checksum verification failed. The file will not be used.');
    try { if (cache) await cache.put(MODEL_URL,new Response(blob,{headers:{'content-type':'application/octet-stream'}})); } catch {}
    modelBytes = buf; onProgress(100,'Model downloaded and SHA-256 verified.'); return buf;
  }
  async function createSession(bytes) {
    const attempts = [];
    if ('gpu' in navigator) attempts.push({engine:'WebGPU',bundle:'ort.webgpu.min.js',ep:'webgpu'});
    attempts.push({engine:'WebAssembly (CPU)',bundle:'ort.wasm.min.js',ep:'wasm'});
    let lastError;
    for (const attempt of attempts) {
      try {
        const runtime = await loadOrt(attempt.bundle);
        const next = await runtime.InferenceSession.create(bytes,{executionProviders:[attempt.ep],graphOptimizationLevel:'all',executionMode:'sequential'});
        return {session:next,engine:attempt.engine,runtime};
      } catch(e) { lastError=e; console.warn('Visual AI Detection backend unavailable:',attempt.engine,e); }
    }
    throw new Error('This browser could not start the model using WebGPU or WebAssembly. '+(lastError?.message||''));
  }
  async function decodeImage(blob) {
    if (typeof createImageBitmap === 'function') {
      try { return await createImageBitmap(blob,{colorSpaceConversion:'none'}); } catch {}
    }
    const url = URL.createObjectURL(blob);
    try { const img = new Image(); img.src=url; await img.decode(); return img; }
    finally { URL.revokeObjectURL(url); }
  }
  function resizeDimensions(bitmap) {
    const w=bitmap.width,h=bitmap.height;
    if (w<32 || h<32) throw new Error('The image must be at least 32 × 32 pixels.');
    if (w*h>MAX_PIXELS) throw new Error('This image exceeds the 16-megapixel processing limit.');
    const scale=RESIZE_EDGE/Math.min(w,h), rw=Math.max(INPUT_SIZE,Math.round(w*scale)), rh=Math.max(INPUT_SIZE,Math.round(h*scale));
    if (rw*rh>MAX_RESIZED_PIXELS) throw new Error('This image aspect ratio is too extreme to process safely.');
    return {rw,rh};
  }
  function preprocess(bitmap,runtime) {
    const {rw,rh}=resizeDimensions(bitmap);
    const canvas=typeof OffscreenCanvas==='function'?new OffscreenCanvas(rw,rh):Object.assign(document.createElement('canvas'),{width:rw,height:rh});
    let pixels;
    try {
      const ctx=canvas.getContext('2d',{willReadFrequently:true});
      if (!ctx) throw new Error('Local image processing is unavailable.');
      ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';ctx.drawImage(bitmap,0,0,rw,rh);
      pixels=ctx.getImageData(Math.floor((rw-INPUT_SIZE)/2),Math.floor((rh-INPUT_SIZE)/2),INPUT_SIZE,INPUT_SIZE).data;
    } finally { canvas.width=0;canvas.height=0; }
    const plane=INPUT_SIZE*INPUT_SIZE,values=new Float32Array(3*plane);
    for(let i=0;i<plane;i++){
      values[i]=(pixels[i*4]/255-MEAN[0])/STD[0];
      values[plane+i]=(pixels[i*4+1]/255-MEAN[1])/STD[1];
      values[2*plane+i]=(pixels[i*4+2]/255-MEAN[2])/STD[2];
    }
    return new runtime.Tensor('float32',values,[1,3,INPUT_SIZE,INPUT_SIZE]);
  }
  async function downloadModel() {
    if (session || busy) return;
    busy=true;controls();$('visualAiProgress').hidden=false;$('visualAiProgress').value=0;
    modelState('Preparing the model. It is downloaded only after you choose this option.');
    try {
      const bytes=await readModel((p,msg)=>{$('visualAiProgress').value=p;status(msg);});
      const ready=await createSession(bytes);
      session=ready.session;ort=ready.runtime;modelBytes=null;
      window.qmDetectorEngine=ready.engine;
      modelState('Model ready in this session. The verified model may also be reused from this browser cache.');
      status('Model ready. Choose Analyze image to run Visual AI Detection on the current image.');
    } catch(e) {
      console.error(e);status(e.name==='AbortError'?'Model download cancelled.':(e.message||'Model setup failed.'));
      modelState('Model is not ready. You can retry. The image bytes are not uploaded.');
    } finally { aborter=null;busy=false;$('visualAiProgress').hidden=true;controls(); }
  }
  async function analyze() {
    if (!imageBlob || !session || busy) return;
    if (imageBlob.size>MAX_IMAGE_BYTES) { status('This image exceeds the 40 MB Visual AI Detection limit.');return; }
    const blob=imageBlob, name=imageName;busy=true;controls();$('visualAiResult').hidden=true;
    let bitmap,tensor,output;
    try {
      status('Preparing the image locally…');
      bitmap=await decodeImage(blob);resizeDimensions(bitmap);tensor=preprocess(bitmap,ort);
      if (bitmap.close) bitmap.close();bitmap=null;
      status('Running visual analysis on this device…');
      const started=performance.now();
      output=await session.run({[session.inputNames[0]]:tensor});
      if (blob !== imageBlob) return; // another image was imported while this one was being analyzed
      const elapsed=Math.round(performance.now()-started),out=output[session.outputNames[0]];
      if(!out?.data||out.data.length<1)throw new Error('The model returned an empty result.');
      const logit=Number(out.data[0]),score=1/(1+Math.exp(-logit));
      if(!Number.isFinite(logit)||!Number.isFinite(score))throw new Error('The model returned an invalid result.');
      const displayScore=score*100;
      $('visualAiScore').textContent='Model signal';
      $('visualAiMeter').style.setProperty('--signal-position',displayScore+'%');
      $('visualAiMeter').setAttribute('aria-valuenow',displayScore.toFixed(1));
      $('visualAiMeter').setAttribute('aria-label','Model output position on the lower-to-higher AI signal scale: '+displayScore.toFixed(1)+' out of 100');
      let summary;
      if (displayScore >= 35 && displayScore <= 65) {
        summary = 'Inconclusive — the model output is near the middle of its scale.';
      } else if (displayScore < 35) {
        summary = 'Lower AI-detector signal — AI images, including some made with Gemini, can score this low.';
      } else {
        summary = 'Higher AI-detector signal — this is not proof that the image is AI-generated.';
      }
      $('visualAiSummary').textContent=summary;
      $('visualAiExplanation').textContent='The marker shows the model’s output on a lower-to-higher AI signal scale. The output is not a validated probability, it examines only the center of the picture, and its accuracy has not been independently checked. Treat the result as one limited clue, not an authenticity verdict.';
      const rows=[['Image analyzed',name],['Model output (0–100 scale)',displayScore.toFixed(2)],['Raw model logit',logit.toFixed(6)],['Execution engine',window.qmDetectorEngine],['Model','TensorFold Detectra v1 · ONNX'],['Model file','43,684,258 bytes · SHA-256 verified'],['Inference time',elapsed+' ms (excludes download and startup)'],['Output tensor',session.outputNames[0]+' · first value read']];
      $('visualAiDetails').replaceChildren(...rows.flatMap(([k,v])=>{const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=k;dd.textContent=v;return [dt,dd];}));
      $('visualAiResult').hidden=false;
      status('Visual AI Detection complete for "'+name+'". Image processed on this device; image not uploaded.');
    } catch(e) { console.error(e);status(e.name==='AbortError'?'Analysis cancelled.':(e.message||'Visual AI Detection failed.')); }
    finally {
      try{tensor?.dispose?.();}catch{}
      if(output)for(const value of Object.values(output)){try{value?.dispose?.();}catch{}}
      if(bitmap?.close)bitmap.close();
      busy=false;controls();
    }
  }
  function setImage(blob,name,note) {
    imageBlob=blob||null;imageName=name||blob?.name||'Imported image';
    $('visualAiResult').hidden=true;
    $('visualAiScore').textContent='';$('visualAiSummary').textContent='';$('visualAiExplanation').textContent='';$('visualAiDetails').replaceChildren();
    status(blob?'Image ready for optional Visual AI Detection.':note||'Import an image to enable Visual AI Detection.');
    controls();
  }
  $('visualAiDownload').addEventListener('click',downloadModel);
  $('visualAiAnalyze').addEventListener('click',analyze);
  $('visualAiCancel').addEventListener('click',()=>{if(aborter)aborter.abort();});
  window.QMDetector={setImage,downloadModel,analyze,isReady:()=>!!session};
  modelState('Model not downloaded. Your image will not be uploaded.');
  controls();
  addEventListener('pagehide',()=>{if(aborter)aborter.abort();if(session){session.release().catch(()=>{});session=null;}modelBytes=null;});
})();