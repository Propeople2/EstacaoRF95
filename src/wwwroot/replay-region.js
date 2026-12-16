import {fftSpectrum} from './signal.js';
import {spectrumDepth} from './charts.js';
import {createReplayReport} from './replay-report.js';
import {previewReplayChannel} from './dsp-studio.js';
import {analyzeReplayIq,packReplayAnalysis} from './replay-analysis.js';
import {compareReplayModel} from './replay-model.js';

export function openReplayRegion(capture,save,decode,exportChannel,saveAnalysis,listen,prepareChannel,filteredCapture,openFiltered,openFft,restored=null,version,openFm){
  const size=256,rows=128;
  const origin=capture.firstSample??0,count=capture.iq.length/2,rate=capture.rate;
  if(count<size)throw Error('A cascata precisa de pelo menos 256 pares I/Q.');
  const low=capture.frequency*1e6-rate/2,bin=rate/size;
  const full=[origin,origin+count,low,low+rate];
  let view=full.slice(),selection=null,anchor=null,draft=null,background=null;
  let frameCache=[],frameKey='',historicalLine=null;
  const modal=document.createElement('dialog');
  modal.className='station-dialog station-dialog-chart';
  modal.setAttribute('aria-label','Cascata do replay I/Q');
  modal.innerHTML='<h2>Cascata do replay I/Q</h2><p>Frequência cresce para a direita e tempo para baixo. Arraste ou digite os quatro limites. O fim da seleção é exclusivo.</p>'+
    '<canvas width="512" height="256" aria-label="Cascata tempo e frequência" style="display:block;width:100%;touch-action:none;cursor:crosshair"></canvas>'+
    '<p class="axes"></p><div class="bounds"></div>'+
    '<p><label>Paleta da cascata <select id="replayPalette"><option value="blue">Azul</option><option value="amber">Âmbar</option></select></label> '+
    '<label>Piso da cascata (dBFS) <input id="replayFloor" type="number" min="-140" max="-20" value="-76"></label> '+
    '<label>Contraste da cascata (dB) <input id="replayContrast" type="number" min="20" max="120" value="76"></label></p>'+
    '<p><label>Linha histórica <input id="replayLine" type="range" min="0" max="127" value="0"></label> <output id="replayLineReadout" aria-label="Posição da linha histórica"></output></p>'+
    '<p class="actions"></p><p role="status"></p>'+
    '<canvas id="replayDepth" width="512" height="256" aria-label="Detalhe 3D da seleção I/Q" style="width:100%" hidden></canvas>';
  const canvas=modal.querySelector('canvas'),ctx=canvas.getContext('2d'),status=modal.querySelector('[role=status]');
  const inputs=['Amostra inicial','Amostra final exclusiva','Frequência inferior (Hz)','Frequência superior (Hz)'].map(label=>{
    const el=document.createElement('label'),input=document.createElement('input');
    input.type='number';input.step='any';el.textContent=label+' ';el.append(input);modal.querySelector('.bounds').append(el);return input;
  });
  function action(label,callback){
    const b=document.createElement('button');b.textContent=label;
    b.onclick=async()=>{try{await callback();}catch(e){status.textContent=e.message;}};
    modal.querySelector('.actions').append(b);return b;
  }
  function fields(area){inputs.forEach((el,i)=>el.value=area[i]);}
  let generation=0,audioUrl=null;
  const mode=document.createElement('select'),label=document.createElement('label'),player=document.createElement('audio');
  label.textContent='Demodulação para escuta ';
  for(const name of ['AM','FM','WFM','USB','LSB','CW'])mode.add(new Option(name,name));
  label.append(mode);modal.querySelector('.actions').before(label,player);
  player.controls=true;player.hidden=true;player.setAttribute('aria-label','Áudio da seleção');
  const identity=document.createElement('output');identity.setAttribute('aria-label','Identificação da seleção');
  const explanation=document.createElement('output');
  explanation.setAttribute('aria-label','Explicação em português');
  explanation.setAttribute('aria-live','polite');
  const explanationLine=document.createElement('p');
  explanationLine.append(explanation);
  modal.querySelector('.actions').after(identity,explanationLine);
  const channelPreview=document.createElement('output');
  channelPreview.setAttribute('aria-label','Prévia do canal filtrado');
  channelPreview.setAttribute('aria-live','polite');
  const channelLine=document.createElement('p');
  channelLine.append(channelPreview);
  explanationLine.after(channelLine);
  const modelOutput=document.createElement('output');
  modelOutput.setAttribute('aria-label','Classificação com modelo local');
  modelOutput.setAttribute('aria-live','polite');
  channelLine.after(modelOutput);
  const prior=capture.replayAnalysis;
  let worker=null,identification=null,modelWorker=null,modelTimer=null,modelResult=null,modelLoading=false;
  function stopModel(){
    clearTimeout(modelTimer);modelTimer=null;
    modelWorker?.terminate();modelWorker=null;
  }
  function resetAudio(){
    generation++;
    worker?.terminate();worker=null;identification=null;identity.textContent='';explanation.textContent='';channelPreview.textContent='';
    stopModel();modelResult=null;modelLoading=false;modelOutput.textContent='';
    if(audioUrl){player.pause();player.removeAttribute('src');player.load();URL.revokeObjectURL(audioUrl);audioUrl=null;}
    player.hidden=true;
  }
  mode.onchange=resetAudio;
  for(const input of inputs)input.addEventListener('input',resetAudio);
  modal.addEventListener('close',resetAudio,{once:true});
  function validate(a){
    if(a[0]<full[0]||a[1]>full[1])throw Error('Trecho incompleto: o intervalo solicitado excede as amostras da captura.');
    if(!a.every(Number.isFinite)||!Number.isSafeInteger(a[0])||!Number.isSafeInteger(a[1])||
      a[0]<view[0]||a[1]>view[1]||a[0]>=a[1]||a[2]<view[2]||a[3]>view[3]||a[2]>=a[3])
      throw Error('Limites inválidos ou fora da janela visível.');
  }
  function paint(){
    ctx.putImageData(background,0,0);
    if(historicalLine!==null){
      ctx.fillStyle='#ffff91';
      ctx.fillRect(0,historicalLine*2+1,512,1);
    }
    const a=draft??selection;if(!a)return;
    const x=(a[2]-view[2])*512/(view[3]-view[2]),y=(a[0]-view[0])*256/(view[1]-view[0]);
    const w=(a[3]-a[2])*512/(view[3]-view[2]),h=(a[1]-a[0])*256/(view[1]-view[0]);
    ctx.fillStyle='rgba(255,195,45,.18)';ctx.fillRect(x,y,w,h);ctx.strokeStyle='#ffdb50';ctx.strokeRect(x,y,w,h);
  }
  const palette=modal.querySelector('#replayPalette'),floorField=modal.querySelector('#replayFloor');
  const contrast=modal.querySelector('#replayContrast'),history=modal.querySelector('#replayLine');
  const historyText=modal.querySelector('#replayLineReadout'),depth=modal.querySelector('#replayDepth');
  const lineSample=index=>Math.floor(view[0]+(index+.5)*(view[1]-view[0])/rows);
  function paintHistory(){
    historyText.textContent=historicalLine===null?'':'Amostra '+lineSample(historicalLine)+' · '+
      ((lineSample(historicalLine)-origin)/rate).toFixed(6)+' s';
  }
  history.oninput=()=>{historicalLine=history.valueAsNumber;paintHistory();paint();};
  const waterfallFloor=()=>floorField.checkValidity()&&floorField.value?floorField.valueAsNumber:-76;
  const waterfallContrast=()=>contrast.checkValidity()&&contrast.value?contrast.valueAsNumber:76;
  function paintDepth(){
    if(depth.hidden||!selection)return;
    const [a,b,l,h]=selection,reverse=[];
    const first=Math.max(a,view[0]),end=Math.min(b,view[1]);
    if(end-first<size){depth.hidden=true;return;}
    const traceCount=Math.min(48,1+end-first-size);
    for(let index=traceCount-1;index>=0;index--){
      const start=first-origin+Math.round((end-first-size)*index/Math.max(1,traceCount-1));
      reverse.push(fftSpectrum(capture.iq,size,start));
    }
    spectrumDepth(depth.getContext('2d'),depth.width,depth.height,reverse,{floor:waterfallFloor(),
      range:waterfallContrast(),automatic:false,view:[(l-low)/rate,(h-low)/rate],tone:palette.value,rows:48,
      axis:{start:l/1e6,end:h/1e6}});
  }
  for(const field of [palette,floorField,contrast])field.onchange=()=>{plot();paintDepth();};
  function plot(){
    const img=ctx.createImageData(512,256),floor=waterfallFloor(),range=waterfallContrast(),amber=palette.value==='amber';
    const key=view.slice(0,2).join(':');
    if(key!==frameKey){
      frameCache=Array.from({length:rows},(_,y)=>{
        const offset=Math.max(view[0],Math.min(view[1]-size,lineSample(y)-size/2))-origin;
        return fftSpectrum(capture.iq,size,offset);
      });
      frameKey=key;
    }
    for(let y=0;y<rows;y++){
      const spec=frameCache[y];
      for(let x=0;x<512;x++){
        const hz=view[2]+(x+.5)*(view[3]-view[2])/512;
        const k=Math.min(size-1,Math.max(0,Math.round((hz-low)/bin)));
        const v=Math.max(0,Math.min(1,(spec[k]-floor)/range));
        for(let dy=0;dy<2;dy++){const p=((2*y+dy)*512+x)*4;
          img.data[p]=amber?255*v:255*Math.max(0,2*v-1);
          img.data[p+1]=(amber?175:230)*v;
          img.data[p+2]=amber?18+42*v:35+160*v;img.data[p+3]=255;}
      }
    }
    background=img;paint();paintHistory();
    modal.querySelector('.axes').textContent=view[2]+' … '+view[3]+' Hz · '+((view[0]-origin)/rate)+' … '+((view[1]-origin)/rate)+' s · FFT 256 · '+bin+' Hz/bin';
  }
  function commit(){
    const a=inputs.map(i=>i.valueAsNumber);validate(a);
    if(selection?.some((v,i)=>v!==a[i]))resetAudio();
    selection=a;paint();paintDepth();
    status.textContent='Amostras ['+a[0]+', '+a[1]+') · '+(a[0]-origin)/rate+' a '+(a[1]-origin)/rate+' s · '+a[2]+' a '+a[3]+' Hz · largura '+(a[3]-a[2])+' Hz.';
    return a;
  }
  function reset(){anchor=draft=null;fields(selection??view);paint();status.textContent='Edição cancelada.';}
  action('Aplicar limites',commit);
  action('Testar modulação e AX.25',async()=>{
    const [a,b,l,h]=commit();resetAudio();const ticket=generation;
    identity.textContent='Analisando a faixa selecionada…';
    try{
      const input=await prepareChannel(a-origin,b-origin,l,h);
      if(ticket!==generation||!modal.open)return;
      const job=new Worker(new URL('./replay-identification-worker.js',import.meta.url),{type:'module'});
      worker=job;
      job.onmessage=({data:r})=>{
        if(worker!==job||ticket!==generation)return;
        job.terminate();worker=null;
        identification=r;
        if(r.error){identity.textContent=r.error;return;}
        const protocol=r.packets.length?'AX.25 G3RUH · '+r.packets.map(p=>p.source+' FCS '+p.fcs.toString(16).toUpperCase()).join(', '):
          'Nenhum · '+(r.decoderIssue??(r.rejected+' FCS rejeitado(s)'));
        identity.textContent='Modulação sugerida (DSP): '+r.hypothesis+' · '+r.analyzed+' pares centrais'+(r.reason?' · '+r.reason:'')+
          '. Protocolo confirmado: '+protocol+'.';
      };
      job.onerror=()=>{
        if(worker!==job||ticket!==generation)return;
        job.terminate();worker=null;
        identification={error:'Falha no analisador local.'};
        identity.textContent=identification.error;
      };
      job.postMessage(input,[input.iq.buffer]);
    }catch(e){
      if(ticket===generation){identification={error:e.message};identity.textContent=e.message;}
    }
  });
  action('Abrir áudio FM e texto RDS',()=>{
    const [a,b,l,h]=commit();
    openFm(a-origin,b-origin,l,h);
    modal.close();
  });
  action('Ouvir seleção',async()=>{
    const [a,b,l,h]=commit();resetAudio();const ticket=generation;
    status.textContent='Preparando áudio da seleção…';
    const blob=await listen(a-origin,b-origin,l,h,mode.value);
    if(ticket!==generation||!modal.open)return;
    audioUrl=URL.createObjectURL(blob);player.src=audioUrl;player.hidden=false;
    status.textContent='Áudio '+mode.value+' · amostras ['+a+', '+b+') · '+l+' a '+h+' Hz.';
    try{await player.play();}catch{if(ticket===generation)status.textContent+=' Pressione reproduzir no controle de áudio.';}
  });
  action('Analisar sinal',()=>{
    const [a,b,l,h]=commit(),r=analyzeReplayIq(capture,a-origin,b-origin,l,h);
    status.textContent='Análise local · amostras ['+r.firstSample+', '+r.endSampleExclusive+') · centro '+r.centerHz+' Hz · largura '+r.widthHz+
      ' Hz · duração '+r.seconds.toFixed(6)+' s · pico '+(r.peakHz===null?'indisponível':r.peakHz+' Hz')+
      ' · SNR estimada '+(r.snrDb===null?'indisponível':r.snrDb.toFixed(1)+' dB')+
      ' (ruído de referência fora da faixa) · '+r.windows+' janelas FFT.'+(r.warnings.length?' '+r.warnings.join('. ')+'.':'');
  });
  async function classifySelection(advanced){
    const [a,b,l,h]=commit(),ticket=generation;
    if(modelLoading||modelWorker)return;
    modelLoading=true;modelResult=null;
    modelOutput.textContent=advanced?'Consultando o XCiT local…':'Analisando OOK/ASK ou FSK/GFSK com o modelo de centroides…';
    let fallback='';
    async function prepareModelInput(){
      if(!advanced||rate!==10000000){
        if(advanced)fallback='XCiT requer amostras a 10 MS/s. Alternativa: modelo de centroides. ';
        return prepareChannel(a-origin,b-origin,l,h);
      }
      const length=Math.min(b-a,8192),start=a+Math.floor((b-a-length)/2),end=start+length;
      const measurement=analyzeReplayIq(capture,start-origin,end-origin,l,h);
      if(measurement.windows===0)throw Error(measurement.warnings.join('. '));
      if(l===full[2]&&h===full[3]){
        return {iq:capture.iq.slice(2*(start-origin),2*(end-origin)),rate,width:h-l,
          sourceFirstSample:start,rawSelection:true};
      }
      return {...await prepareChannel(start-origin,end-origin,l,h,true),snrDb:measurement.snrDb};
    }
    const input=await prepareModelInput().catch(error=>{
      if(ticket===generation){modelLoading=false;modelOutput.textContent=error.message;}
      return null;
    });
    if(!input||ticket!==generation||!modal.open)return;
    modelLoading=false;
    function startModel(classifier,fallback=''){
      const job=new Worker(new URL('./replay-model-worker.js',import.meta.url),{type:'module'});
      modelWorker=job;
      const finish=({model,error})=>{
        if(modelWorker!==job||ticket!==generation)return;
        stopModel();
        if(error&&classifier==='embedded'){
          modelOutput.textContent=error+' Usando o modelo de centroides…';
          startModel('centroids',error+' Alternativa: modelo de centroides. ');
          return;
        }
        if(error){modelOutput.textContent=fallback+error;return;}
        modelResult=model;
        if(model.kind==='embedded'){
          const hypotheses=model.hypotheses.map(item=>item.family+' '+(100*item.score).toFixed(1)+'%').join(' · ');
          const samples=Number.isSafeInteger(model.firstSourceSample)?
            ' · amostras ['+model.firstSourceSample+', '+model.endSourceSampleExclusive+')':'';
          modelOutput.textContent='Hipótese XCiT: '+model.family+' · '+model.version+samples+
            ' · '+model.reason+'.'+(hypotheses?' Escores do modelo: '+hypotheses+'.':'');
          return;
        }
        const canCompare=prior?.model&&a===full[0]&&b===full[1]&&l===prior.lowHz&&h===prior.highHz;
        modelOutput.textContent=fallback+'Hipótese do modelo: '+model.family+' · '+model.reason+
          ' (centroides).'+(canCompare?' '+compareReplayModel(prior.model,model):'');
      };
      job.onmessage=({data})=>finish(data);
      job.onerror=()=>finish({error:'Falha no modelo local.'});
      modelTimer=setTimeout(()=>finish({error:'Tempo limite do modelo local excedido.'}),classifier==='embedded'?12000:5000);
      const message={...input,classifier};
      // Keep the prepared channel for fallback. Transfer it only to the last worker.
      if(classifier==='embedded')job.postMessage(message);
      else job.postMessage(message,[input.iq.buffer]);
    }
    startModel(advanced&&!fallback?'embedded':'centroids',fallback);
  }
  action('Classificar OOK ou FSK',()=>classifySelection(false));
  action('Classificar com modelo avançado',()=>classifySelection(true));
  action('Explicar resultado',()=>{
    const [a,b,l,h]=commit(),measurement=analyzeReplayIq(capture,a-origin,b-origin,l,h);
    const hz=value=>value.toLocaleString('pt-BR',{maximumFractionDigits:3})+' Hz';
    const lines=['O recorte tem '+(b-a)+' pares I/Q e cobre '+hz(l)+' a '+hz(h)+'.'];
    if(measurement.peakHz!==null)lines.push('O pico medido está em '+hz(measurement.peakHz)+'.');
    if(measurement.snrDb!==null)
      lines.push('A relação sinal-ruído estimada é de '+measurement.snrDb.toFixed(1).replace('.',',')+' dB, usando como referência o ruído fora da faixa selecionada.');
    lines.push(...measurement.warnings.map(warning=>warning+'.'));
    const checked=identification;
    if(worker)lines.push('A verificação de modulação e protocolo está em andamento.');
    else if(!checked)lines.push('A modulação e o protocolo ainda não foram testados neste recorte.');
    else if(checked.error)lines.push('O analisador não concluiu o teste: '+checked.error);
    else{
      lines.push('Hipótese de modulação: '+checked.hypothesis+(checked.reason?' ('+checked.reason+')':'')+'.');
      if(checked.packets.length)
        lines.push('O leitor AX.25 G3RUH confirmou '+checked.packets.length+' quadro(s) com FCS válido.');
      else if(checked.decoderIssue)lines.push('AX.25 G3RUH sem confirmação: '+checked.decoderIssue+'.');
      else lines.push('Nenhum quadro AX.25 G3RUH foi confirmado. O leitor rejeitou '+checked.rejected+' FCS.');
    }
    explanation.textContent=lines.join(' ');
  });
  action('Zoom na seleção',()=>{const a=commit();if(a[1]-a[0]<size)throw Error('Zoom requer 256 pares I/Q.');view=a.slice();plot();});
  action('Detalhe 3D da seleção',()=>{
    const open=depth.hidden,[a,b]=commit();
    if(open&&b-a<size)throw Error('O detalhe 3D requer ao menos 256 pares na seleção.');
    depth.hidden=!open;paintDepth();
  });
  action('Abrir seleção no Analisador FFT',()=>{
    const [a,b,l,h]=commit();
    openFft(a-origin,b-origin,l,h);
    modal.close();
  });
  const pack=action('Salvar análise com I/Q',async()=>{
    const [a,b,l,h]=commit();pack.disabled=true;
    if(modelLoading||modelWorker){pack.disabled=false;throw Error('Aguarde a classificação local antes de salvar.');}
    try{saveAnalysis(await packReplayAnalysis(capture,a-origin,b-origin,l,h,modelResult));status.textContent='Análise e amostras I/Q originais exportadas juntas.';}
    finally{pack.disabled=false;}
  });
  action('Exportar relatório HTML',async()=>{
    const [a,b,low,high]=commit(),first=a-origin,end=b-origin,ticket=generation;
    const measurement=analyzeReplayIq(capture,first,end,low,high);
    if(!measurement.windows)throw Error(measurement.warnings.join('. '));
    const report=await createReplayReport({version,capture,first,end,low,high,measurement,identification,
      image:canvas.toDataURL('image/png')});
    if(ticket!==generation||!modal.open)return;
    const url=URL.createObjectURL(report),link=document.createElement('a');
    link.href=url;link.download='relatorio-iq-rf95.html';link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1500);
    status.textContent='Relatório HTML exportado.';
  });
  action('Janela inteira',()=>{view=full.slice();plot();fields(selection??view);});
  action('Medir pico na região',()=>{
    const [a,b,l,h]=commit(),first=Math.max(0,Math.ceil((l-low)/bin)),end=Math.min(size,Math.ceil((h-low)/bin));
    if(first>=end||b-a<size)throw Error('Selecione ao menos um bin FFT e 256 pares.');
    const windows=Math.min(256,1+Math.ceil((b-a-size)/size));let peak=-Infinity,at=0;
    for(let i=0;i<windows;i++){
      const pos=a+Math.round(i*(b-a-size)/Math.max(1,windows-1));
      const spectrum=fftSpectrum(capture.iq,size,pos-origin);
      for(let k=first;k<end;k++)if(spectrum[k]>peak){peak=spectrum[k];at=k;}
    }
    status.textContent+=' Pico observado '+(low+bin*at)+' Hz · '+peak.toFixed(2)+' dBFS · '+windows+' janelas FFT.';
  });
  const store=action('Guardar recorte temporal I/Q',async()=>{
    const [a,b,l,h]=commit();if(b-a<2)throw Error('Selecione ao menos dois pares I/Q.');
    store.disabled=true;try{await save(a-origin,b-origin,l,h);status.textContent='Recorte temporal guardado com a faixa de análise na nota. O I/Q contém toda a banda original.';}finally{store.disabled=false;}
  });
  action('Prévia do canal filtrado',()=>{
    const [a,b,l,h]=commit();
    const {plan,center,tunedHz,widthHz,pairs,offset}=previewReplayChannel(capture,a-origin,b-origin,l,h);
    const cut=plan.blocks.at(-1).value;
    const ax25=widthHz>=24000&&plan.rate>=32000?
      'AX.25 G3RUH: taxa e largura compatíveis.':'AX.25 G3RUH: requer ao menos 24.000 Hz e 32.000 S/s.';
    const steps=plan.blocks.filter(block=>block.type==='decimate').map(block=>'÷'+block.value);
    channelPreview.textContent='Centro '+tunedHz+' Hz · deslocamento '+(tunedHz-center)+' Hz · FIR de ±'+cut+
      ' Hz no centro indicado · '+rate+' → '+plan.rate+' S/s'+(steps.length?' ('+steps.join(' e ')+')':'')+
      ' · '+pairs+' pares CI8 · primeiro centro na amostra '+(a+offset)+'. '+ax25+
      ' Escuta: WAV PCM. Em Programas, confira a entrada exigida por cada motor.';
  });
  action('Abrir canal filtrado em Programas',async()=>{
    const [a,b,l,h]=commit();resetAudio();
    const ticket=generation;
    const filtered=await filteredCapture(a-origin,b-origin,l,h);
    if(ticket!==generation||!modal.open)return;
    modal.close();
    openFiltered(filtered);
  });
  action('Decodificar intervalo temporal',()=>{
    const [a,b,l,h]=commit();
    decode(a-origin,b-origin,l,h);modal.close();
  });
  const exportButton=action('Exportar faixa filtrada SigMF',async()=>{
    const [a,b,l,h]=commit();exportButton.disabled=true;
    try{const pairs=await exportChannel(a-origin,b-origin,l,h);status.textContent='Canal filtrado exportado · '+pairs+' pares I/Q.';}
    finally{exportButton.disabled=false;}
  });
  action('Fechar',()=>modal.close());
  function point(e){
    const r=canvas.getBoundingClientRect(),u=(e.clientX-r.left)/r.width,v=(e.clientY-r.top)/r.height;
    if(u<0||v<0||u>1||v>1)return null;
    return [Math.round(view[0]+v*(view[1]-view[0])),view[2]+u*(view[3]-view[2])];
  }
  function rect(a,b){return [Math.min(a[0],b[0]),Math.max(a[0],b[0]),Math.min(a[1],b[1]),Math.max(a[1],b[1])];}
  canvas.onpointerdown=e=>{if(e.button!==0||!e.isPrimary)return;anchor=point(e);canvas.setPointerCapture(e.pointerId);};
  canvas.onpointermove=e=>{if(!anchor)return;const p=point(e);draft=p?rect(anchor,p):null;paint();};
  canvas.onpointerup=e=>{if(!anchor)return;const p=point(e),a=p&&rect(anchor,p);anchor=draft=null;
    try{if(!a)throw Error('Seleção fora da cascata.');validate(a);fields(a);commit();}catch(error){reset();status.textContent=error.message;}};
  canvas.onpointercancel=reset;
  modal.addEventListener('cancel',e=>{
    if(anchor||inputs.some((v,i)=>v.valueAsNumber!==(selection??view)[i])){e.preventDefault();reset();}
  });
  modal.addEventListener('close',()=>modal.remove(),{once:true});
  if(prior?.format===1 && Number.isFinite(prior.lowHz)&&Number.isFinite(prior.highHz)&&
    prior.lowHz>=full[2]&&prior.highHz<=full[3]&&prior.lowHz<prior.highHz){
    selection=[full[0],full[1],prior.lowHz,prior.highHz];
    status.textContent='Faixa da análise salva restaurada. Analisar sinal recalcula as medições.';
  }
  if(restored){validate(restored);selection=restored.slice();}
  document.body.append(modal);modal.showModal();fields(selection??view);plot();
}
