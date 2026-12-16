import {wav} from './signal.js';
import {rdsSampleLimit} from './rds.js';
import {describeEvidenceCapture,validEvidenceAnchor} from './measurement-evidence.js';

const widthHz=220000;
const maximumPairs=4_000_000;

function checkWindow(capture,first,end,tunedHz){
  const {rate,frequency,iq}=capture,offsetHz=tunedHz-Math.round(frequency*1e6);
  if(!Number.isSafeInteger(tunedHz)||!Number.isSafeInteger(first)||!Number.isSafeInteger(end)||
      rate<256000||first<0||end>iq.length/2||end-first<Math.ceil(rate/4)||
      end-first>Math.min(maximumPairs,rdsSampleLimit(rate)))
    throw new Error('Escolha uma seleção FM válida de pelo menos 250 ms, a partir de 256 kS/s.');
  if(Math.abs(offsetHz)+widthHz/2>rate/2)throw new Error('A sintonia e os 220 kHz precisam caber no I/Q.');
  return offsetHz;
}

export async function readFmReplayLink(data,resolve){
  const {format,formatVersion,anchor,firstSample,endSampleExclusive,tunedHz}=data??{};
  if(format!=='estacao-rf95-fm-replay'||formatVersion!==1||!validEvidenceAnchor(anchor)||!anchor.archiveId||
      !Number.isSafeInteger(firstSample)||!Number.isSafeInteger(endSampleExclusive)||!Number.isSafeInteger(tunedHz))
    throw new Error('Vínculo de replay FM inválido.');
  const first=firstSample-anchor.rootSample,end=endSampleExclusive-anchor.rootSample;
  if(first<0||end<=first||end>anchor.bytes/2)throw new Error('O recorte FM está fora dos limites da captura.');
  const capture=await resolve(anchor);
  checkWindow(capture,first,end,tunedHz);
  return {capture,first,end,tunedHz};
}

export function openFmReplay({capture,first,end,tunedHz,version,download,openSource}){
  const offsetHz=checkWindow(capture,first,end,tunedHz);
  const root=capture.firstSample??0,firstSample=root+first,endSampleExclusive=root+end;
  const d=document.createElement('dialog');
  d.className='station-dialog station-dialog-replay';
  d.setAttribute('aria-label','Replay FM e RDS');
  d.innerHTML='<h2>Replay FM e RDS</h2><p id="fmReplayOrigin"></p><p id="fmReplayState" role="status"></p>'+
    '<p id="fmReplayText"></p><audio controls preload="metadata" hidden aria-label="Áudio do recorte FM"></audio><div class="tools"></div>';
  const state=d.querySelector('#fmReplayState'),text=d.querySelector('#fmReplayText'),player=d.querySelector('audio');
  const utc=Date.parse(capture.time);
  const windowUtc=Number.isFinite(utc)?new Date(utc+1000*first/capture.rate).toISOString():null;
  const stamp=windowUtc??'UTC indisponível';
  d.querySelector('#fmReplayOrigin').textContent=[capture.source,capture.archiveId?'Arquivo '+capture.archiveId:null,
    stamp,tunedHz+' Hz','pares ['+firstSample+', '+endSampleExclusive+')','WFM / RDS · '+version].filter(Boolean).join(' · ');
  function action(label,run){
    const b=document.createElement('button');b.textContent=label;
    b.onclick=async()=>{try{await run();}catch(error){state.textContent=error.message;}};
    d.querySelector('.tools').append(b);return b;
  }
  action('Fechar replay FM',()=>d.close());
  action('Voltar ao I/Q do replay FM',()=>{d.close();openSource(capture,[firstSample,endSampleExclusive,tunedHz-widthHz/2,tunedHz+widthHz/2]);});
  let url=null,worker=null,timer=null;
  d.addEventListener('close',()=>{clearTimeout(timer);worker?.terminate();player.pause();if(url)URL.revokeObjectURL(url);d.remove();},{once:true});
  document.body.append(d);d.showModal();
  state.textContent='Reconstruindo áudio e lendo RDS do mesmo recorte…';
  worker=new Worker(new URL('./fm-replay-worker.js',import.meta.url),{type:'module'});
  const fail=error=>{clearTimeout(timer);worker?.terminate();worker=null;state.textContent=error;};
  timer=setTimeout(()=>fail('O replay FM excedeu o tempo de processamento.'),15000);
  worker.onerror=()=>fail('Falha no processamento do replay FM.');
  worker.onmessage=({data})=>{
    if(!worker||!d.open)return;
    if(data.error){fail(data.error);return;}
    clearTimeout(timer);worker.terminate();worker=null;
    const {station,evidence,audio}=data,hasAudio=audio.audio.length>0&&audio.rms>.0001;
    const rdsMessage=station?'RDS confirmado por '+station.groupCount+' grupo(s)':
      evidence.state==='ambiguous-pi'?'RDS ambíguo · identificadores com a mesma contagem':'Nenhum grupo RDS confirmado';
    state.textContent=(hasAudio?'Áudio preparado':'Áudio indisponível · sem nível no recorte')+' · '+rdsMessage;
    text.textContent=station?[station.pi,station.service,station.radiotext,station.enhancedRadioText?.value,
      station.radioTextPlus?.artist,station.radioTextPlus?.title,station.radioTextPlus?.album].filter(Boolean).join(' · '):
      evidence.state==='ambiguous-pi'?evidence.candidates.map(item=>item.pi+' ('+item.validGroups+')').join(' · '):'';
    const report={format:'estacao-rf95-fm-diagnostic',formatVersion:1,version,
      selection:{source:capture.source,archiveId:capture.archiveId??null,firstSample,endSampleExclusive,windowUtc,
        rate:capture.rate,tunedHz,widthHz},
      audio:{available:hasAudio,rate:audio.sampleRate,frames:audio.audio.length,channels:audio.right?2:1,rms:audio.rms},
      rds:{...evidence,station}};
    action('Exportar diagnóstico FM e RDS',()=>download('diagnostico-fm-rds-rf95.json',JSON.stringify(report,null,2),'application/json'));
    if(hasAudio){
      const blob=new Blob([wav(audio)],{type:'audio/wav'});
      url=URL.createObjectURL(blob);player.src=url;player.hidden=false;
      action('Exportar áudio FM WAV',()=>download('replay-fm-rf95.wav',blob,'audio/wav'));
    }
    if(capture.archiveId&&(hasAudio||station)){
      const save=action('Salvar vínculo FM e RDS',async()=>{
        save.disabled=true;
        try{
          const anchor={...await describeEvidenceCapture(capture),position:0};
          if(d.open)download('replay-fm-rds-rf95.json',JSON.stringify({format:'estacao-rf95-fm-replay',
            formatVersion:1,version,anchor,firstSample,endSampleExclusive,tunedHz},null,2),'application/json');
        }finally{save.disabled=false;}
      });
    }
  };
  const iq=capture.iq.slice(first*2,end*2);
  worker.postMessage({capture:{iq,rate:capture.rate},offsetHz,widthHz},[iq.buffer]);
}
