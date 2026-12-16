export {tvProgramFormat as clearTvVideo} from './tv-program.js';

let libraryPromise;

export function prepareTvProgram(file,result,format,signal){
  if(!format.isolate)return Promise.resolve(file);
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL('./tv-program-worker.js',import.meta.url),{type:'module'});
    const finish=(error,video)=>{
      worker.terminate();
      signal.removeEventListener('abort',cancel);
      if(error)reject(error);
      else resolve(video);
    };
    const cancel=()=>finish(signal.reason);
    if(signal.aborted){cancel();return;}
    signal.addEventListener('abort',cancel,{once:true});
    worker.onmessage=({data})=>finish(data.error?new Error(data.error):null,data.video);
    worker.onerror=()=>finish(new Error('Falha ao separar o programa de TV.'));
    worker.postMessage({file,result:{firstSync:result.firstSync,layout:result.layout,transportId:result.transportId},selection:format.isolate});
  });
}

function loadMpegts(){
  if(globalThis.mpegts)return Promise.resolve(globalThis.mpegts);
  libraryPromise??=new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    script.src=new URL('./vendor/mpegts-1.8.2.min.js',import.meta.url);
    script.onload=()=>globalThis.mpegts?resolve(globalThis.mpegts):reject(new Error('O reprodutor H.264 não carregou.'));
    script.onerror=()=>reject(new Error('O reprodutor H.264 não está disponível no pacote.'));
    document.head.append(script);
  }).catch(error=>{libraryPromise=null;throw error;});
  return libraryPromise;
}

export async function playTvArchive(file,video,format,onStatus,onPrivateData){
  const mpegts=await loadMpegts();
  if(!video.isConnected)return ()=>{};
  if(!mpegts.isSupported())throw new Error('O navegador não oferece a reprodução H.264 pelo Media Source.');
  if(mpegts.LoggingControl)mpegts.LoggingControl.enableAll=false;
  const url=URL.createObjectURL(file);
  let player;
  const close=()=>{
    video.pause();
    if(player){player.destroy();player=null;}
    URL.revokeObjectURL(url);
  };
  try{
    player=mpegts.createPlayer({type:'mpegts',url,isLive:false,hasVideo:true,hasAudio:format.hasAudio},
      {lazyLoad:false,enableWorker:false,enableWorkerForMSE:false});
    player.on(mpegts.Events.ERROR,(_type,detail)=>onStatus('Falha no vídeo local · '+detail));
    if(onPrivateData)player.on(mpegts.Events.PES_PRIVATE_DATA_ARRIVED,onPrivateData);
    player.attachMediaElement(video);
    player.load();
    video.addEventListener('playing',()=>onStatus(format.hasAudio?'Vídeo local · H.264 / AAC':'Vídeo local · H.264'),{once:true});
    video.addEventListener('ended',()=>onStatus('Fim da gravação'),{once:true});
    player.play()?.catch(()=>{if(video.isConnected)onStatus('Use o botão Reproduzir do vídeo.');});
    return close;
  }catch(error){close();throw error;}
}
