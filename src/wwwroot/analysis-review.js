import {checkSigmfLength,readSigmfArchive,readSigmfMetadata} from './sigmf-archive.js';
import {analyzeReplayIq} from './replay-analysis.js';

export function openAnalysisReview(api){
  const d=document.createElement('dialog');
  d.setAttribute('aria-label','Comparar análises I/Q');
  d.style.cssText='background:silver;max-width:92vw;max-height:90vh;overflow:auto';
  d.innerHTML='<h2>Comparar análises I/Q</h2><div style="display:flex;flex-wrap:wrap;gap:12px"></div><button>Fechar</button>';
  d.querySelector('button').onclick=()=>d.close();
  const comparison=document.createElement('output');
  comparison.setAttribute('aria-label','Comparação nas mesmas condições');
  comparison.setAttribute('aria-live','polite');
  d.querySelector('div').after(comparison);
  const results={};
  function compare(){
    const {A,B}=results;
    if(!A||!B){comparison.textContent='';return;}
    if(A.key!==B.key){
      comparison.textContent='Comparação direta indisponível: taxa, centro, faixa ou configuração de medição diferentes.';
      return;
    }
    const delta=(a,b,unit)=>Number.isFinite(a)&&Number.isFinite(b)?(b-a).toLocaleString('pt-BR',{maximumFractionDigits:2})+' '+unit:'indisponível';
    comparison.textContent='Mesmas condições · diferenças B − A: pico '+delta(A.metrics.peakHz,B.metrics.peakHz,'Hz')+
      ' · SNR '+delta(A.metrics.snrDb,B.metrics.snrDb,'dB')+'.';
  }
  const decisions={correct:'Correto',wrong:'Rótulo errado',noise:'É só ruído'};
  for(const side of ['A','B']){
    const panel=document.createElement('fieldset');panel.style.maxWidth='35em';
    panel.innerHTML='<legend>Captura '+side+'</legend><label>Análise SigMF '+side+' <input type="file" accept=".sigmf"></label><p class="metrics"></p>'+
      '<label>Rótulo corrigido <input maxlength="100"></label><div class="choices"></div><p role="status"></p>';
    d.querySelector('div').append(panel);
    const [file,label]=panel.querySelectorAll('input'),status=panel.querySelector('[role=status]'),metrics=panel.querySelector('.metrics');
    let key=null,revision=0;
    const choices=panel.querySelector('.choices');
    function enabled(on){for(const b of choices.children)b.disabled=!on;label.disabled=!on;}
    function show(saved){
      label.value=saved.label??'';
      status.textContent=saved.decision?'Revisão salva · '+decisions[saved.decision]+' · '+saved.utc:'Aguardando revisão.';
    }
    for(const [decision,text] of Object.entries(decisions)){
      const b=document.createElement('button');b.textContent=text;choices.append(b);
      b.onclick=async()=>{
        const id=revision;enabled(false);
        try{
          const res=await api('analysis-review/'+key,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({decision,label:label.value})});
          const saved=await res.json();if(revision===id)show(saved);
        }catch(e){if(revision===id)status.textContent=e.message;}finally{if(revision===id)enabled(true);}
      };
    }
    enabled(false);
    file.onchange=async()=>{
      const id=++revision;key=null;delete results[side];compare();enabled(false);metrics.textContent='';label.value='';status.textContent='Lendo arquivo…';
      try{
        const a=await readSigmfArchive(file.files[0]),m=readSigmfMetadata(a.metadata,1),review=a.metadata.global['rf95:replay_analysis'];
        if(!a.verified||m.format!=='ci8'||review?.format!==1)throw Error('Escolha um pacote de análise CI8 com SHA-512 verificado.');
        checkSigmfLength(a.bytes.byteLength,m);
        const iq=new Int8Array(a.bytes),r=analyzeReplayIq({...m,iq},0,iq.length/2,review.lowHz,review.highHz);
        if(!r.windows)throw Error(r.warnings.join('. '));
        const fingerprint=[a.metadata.global['core:sha512'],m.source,m.time,m.firstSample,m.rate,m.frequency,review.lowHz,review.highHz,review.engine,review.modelVersion];
        const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(fingerprint)));
        const hash=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
        const saved=await(await api('analysis-review/'+hash)).json();
        if(id!==revision)return;
        key=hash;metrics.textContent=[file.files[0].name,m.source,m.time??'UTC desconhecido',r.centerHz+' Hz',r.widthHz+' Hz de largura',
          r.seconds.toFixed(6)+' s','SNR '+(r.snrDb===null?'indisponível':r.snrDb.toFixed(1)+' dB'),'Pico '+(r.peakHz??'—')+' Hz'].join(' · ');
        results[side]={metrics:r,key:JSON.stringify([m.rate,m.frequency,iq.length,review.lowHz,review.highHz,review.engine,review.modelVersion])};
        compare();
        show(saved);enabled(true);
      }catch(e){if(id===revision)status.textContent=e.message;}
    };
  }
  d.addEventListener('close',()=>d.remove(),{once:true});document.body.append(d);d.showModal();
}
