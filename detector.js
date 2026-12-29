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
  const status = (s) => { $('deepStatus').textContent = s; };
  const modelState = (s) => { $('deepModelState').textContent = s; };
  function controls() {
    $('deepDownload').disabled = busy || !!session;
    $('deepDownload').textContent = session ? 'Model ready' : 'Download model (43.7 MB)';
    $('deepAnalyze').disabled = busy || !session || !imageBlob;
    $('deepCancel').hidden = !aborter;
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
      s.src = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@' + ORT_VERSION + '/dist/' + bundle;
      s.onload = resolve;
      s.onerror = () => reject(new Error('Could not load the on-device inference runtime.'));
      document.head.append(s);
    });
    if (!window.ort) throw new Error('The inference runtime did not initialize.');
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
      } catch(e) { lastError=e; console.warn('Deep Check backend unavailable:',attempt.engine,e); }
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
    busy=true;controls();$('deepProgress').hidden=false;$('deepProgress').value=0;
    modelState('Preparing the model. It is downloaded only after you choose this option.');
    try {
      const bytes=await readModel((p,msg)=>{$('deepProgress').value=p;status(msg);});
      const ready=await createSession(bytes);
      session=ready.session;ort=ready.runtime;modelBytes=null;
      window.qmDetectorEngine=ready.engine;
      modelState('Model ready in this session. The verified model may also be reused from this browser cache.');
      status('Model ready. Choose Analyze image to run Deep Check on the current image.');
    } catch(e) {
      console.error(e);status(e.name==='AbortError'?'Model download cancelled.':(e.message||'Model setup failed.'));
      modelState('Model is not ready. You can retry. The image bytes are not uploaded.');
    } finally { aborter=null;busy=false;$('deepProgress').hidden=true;controls(); }
  }
  async function analyze() {
    if (!imageBlob || !session || busy) return;
    if (imageBlob.size>MAX_IMAGE_BYTES) { status('This image exceeds the 40 MB Deep Check limit.');return; }
    const blob=imageBlob, name=imageName;busy=true;controls();$('deepResult').hidden=true;
    let bitmap,tensor,output;
    try {
      status('Preparing the image locally…');
      bitmap=await decodeImage(blob);resizeDimensions(bitmap);tensor=preprocess(bitmap,ort);
      if (bitmap.close) bitmap.close();bitmap=null;
      status('Running visual analysis on this device…');
      const started=performance.now();
      output=await session.run({[session.inputNames[0]]:tensor});
      const elapsed=Math.round(performance.now()-started),out=output[session.outputNames[0]];
      if(!out?.data||out.data.length<1)throw new Error('The model returned an empty result.');
      const logit=Number(out.data[0]),score=1/(1+Math.exp(-logit));
      if(!Number.isFinite(logit)||!Number.isFinite(score))throw new Error('The model returned an invalid result.');
      $('deepScore').textContent='Model output: '+(score*100).toFixed(1)+' / 100';
      $('deepExplanation').textContent=Math.abs(logit)<0.05
        ? 'The model output is very close to its midpoint. This is inconclusive and should not be interpreted as evidence for or against AI generation.'
        : 'This is an uncalibrated model output, not a probability. QuickMark has not independently validated this detector’s accuracy, so this number cannot establish whether the image is AI-generated.';
      const rows=[['Image analyzed',name],['Raw model logit',logit.toFixed(6)],['Execution engine',window.qmDetectorEngine],['Model','TensorFold Detectra v1 · ONNX'],['Model file','43,684,258 bytes · SHA-256 verified'],['Inference time',elapsed+' ms (excludes download and startup)'],['Output tensor',session.outputNames[0]+' · first value read']];
      $('deepDetails').replaceChildren(...rows.flatMap(([k,v])=>{const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=k;dd.textContent=v;return [dt,dd];}));
      $('deepResult').hidden=false;
      status('Deep Check complete for "'+name+'". Image processed on this device; image not uploaded.');
    } catch(e) { console.error(e);status(e.name==='AbortError'?'Analysis cancelled.':(e.message||'Deep Check failed.')); }
    finally {
      try{tensor?.dispose?.();}catch{}
      if(output)for(const value of Object.values(output)){try{value?.dispose?.();}catch{}}
      if(bitmap?.close)bitmap.close();
      busy=false;controls();
    }
  }
  function setImage(blob,name) {
    imageBlob=blob||null;imageName=name||blob?.name||'Imported image';
    $('deepResult').hidden=true;
    $('deepScore').textContent='';$('deepExplanation').textContent='';$('deepDetails').replaceChildren();
    status(blob?'Image ready for optional Deep Check.':'Import an image to enable Deep Check.');
    controls();
  }
  $('deepDownload').addEventListener('click',downloadModel);
  $('deepAnalyze').addEventListener('click',analyze);
  $('deepCancel').addEventListener('click',()=>{if(aborter)aborter.abort();});
  window.QMDetector={setImage,downloadModel,analyze,isReady:()=>!!session};
  modelState('Model not downloaded. Your image will not be uploaded.');
  controls();
  addEventListener('pagehide',()=>{if(aborter)aborter.abort();if(session){session.release().catch(()=>{});session=null;}modelBytes=null;});
})();