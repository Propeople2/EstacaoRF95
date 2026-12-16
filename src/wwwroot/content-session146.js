// One worker per scan. At most one candidate in flight. The input is
// transferred once and never stored in the queue, preferences or diagnostics.
export function contentSession146(signal){
  let worker;
  function close(){worker?.terminate();worker=null;}
  function classify({audio,rate}){
    signal.throwIfAborted();
    worker??=new Worker(new URL('./audio-worker146.js',import.meta.url),{type:'module'});
    return new Promise((resolve,reject)=>{
      const finish=(err,v)=>{
        clearTimeout(timer);signal.removeEventListener('abort',abort);
        worker.onerror=worker.onmessage=worker.onmessageerror=null;
        if(err){close();reject(err);}else resolve(v);
      };
      const abort=()=>finish(signal.reason);
      const failed=()=>finish(Error('YAMNet'));
      const timer=setTimeout(failed,20000);
      worker.onerror=worker.onmessageerror=failed;
      worker.onmessage=({data})=>['voice','music','unknown'].includes(data?.label)?finish(null,data):failed();
      signal.addEventListener('abort',abort,{once:true});
      try{worker.postMessage({audio,rate},[audio.buffer]);}catch{failed();}
    });
  }
  return {classify,close};
}
