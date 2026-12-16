import {sliceSessionClipOrigin} from './recording-index.js';

const escapeHtml=value=>String(value??'—').replace(/[&<>"']/g,s=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[s]));
const hex=buffer=>Array.from(new Uint8Array(buffer),byte=>byte.toString(16).padStart(2,'0')).join('');

export async function createReplayReport({version,capture,first,end,low,high,measurement,identification,image}){
  const iq=capture.iq.subarray(first*2,end*2);
  const sha256=hex(await crypto.subtle.digest('SHA-256',iq));
  const parts=capture.sessionClipOrigin?sliceSessionClipOrigin(capture.sessionClipOrigin,measurement.firstSample,end-first):null;
  const part=parts?.parts[0],UTC=Date.parse(part?.partUtc??capture.time);
  const report={format:'estacao-rf95-relatorio-iq',version,source:{label:capture.source,archiveId:capture.archiveId??null,
    utc:Number.isFinite(UTC)?new Date(UTC+1000*(part?.offsetInPart??first)/capture.rate).toISOString():null,rate:capture.rate,
    centerHz:capture.frequency*1e6,bytes:iq.length,sha256,sessionClipOrigin:parts},parameters:{low,high,fft:'Hann',engine:'rf95-spectrum/1'},
    measurement,identification};
  const rows=Object.entries({
    'Versão da Estação':version,'Fonte':report.source.label,'Arquivo':report.source.archiveId,'Sessão de origem':parts?.sessionId,
    'UTC do recorte':report.source.utc,'Primeiro par':measurement.firstSample,'Fim exclusivo':measurement.endSampleExclusive,
    'Centro da captura (Hz)':report.source.centerHz,'Taxa da captura (S/s)':report.source.rate,
    'Faixa selecionada (Hz)':low+' a '+high,'Duração (s)':measurement.seconds,'Pico medido (Hz)':measurement.peakHz,
    'SNR estimada (dB)':measurement.snrDb,'Janelas FFT':measurement.windows,'Janela FFT':'Hann',
    'SHA-256 dos bytes CI8':sha256,'Hipótese de modulação':identification?.hypothesis,
    'Motivo':identification?.reason,'Quadros AX.25 com FCS válido':identification?.packets?.length,
    'Resultado do leitor':identification?.error??identification?.decoderIssue??(identification?'FCS rejeitados: '+identification.rejected:'Ainda não executado'),
    'Limitações':measurement.warnings.join('. ')||'—'
  }).map(([key,value])=>'<tr><th>'+escapeHtml(key)+'</th><td>'+escapeHtml(value)+'</td></tr>').join('');
  const embedded=JSON.stringify(report).replace(/</g,'\\u003c');
  return new Blob(['<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width">'+
    '<title>Relatório I/Q · Estação RF 95</title><style>body{font:16px system-ui;margin:2rem;max-width:64rem}'+
    'th,td{padding:.35rem;text-align:left;overflow-wrap:anywhere}tr:nth-child(even){background:#e6f1eb}img{max-width:100%}</style>'+
    '<h1>Relatório I/Q · Estação RF 95</h1><img alt="Cascata e retângulo do replay" src="'+escapeHtml(image)+'"><table>'+rows+
    '</table><h2>Repetir a medição</h2><p>Abra o recorte CI8 ou o pacote gerado em Salvar análise com I/Q.</p>'+
    '<label>Recorte I/Q <input type="file" accept=".ci8,.cs8,.sigmf,.sigmf-data"></label><p><output aria-live="polite"></output></p>'+
    '<script id="measurement" type="application/json">'+embedded+'</script><script>('+repeatOutsideStation.toString()+')();</script></html>'],
    {type:'text/html;charset=utf-8'});
}

function repeatOutsideStation(){
  const report=JSON.parse(document.querySelector('#measurement').textContent);
  const output=document.querySelector('output'),fileInput=document.querySelector('input');
  let generation=0;
  fileInput.onchange=async()=>{
    const ticket=++generation;
    const file=fileInput.files[0];
    if(!file)return;
    output.textContent='Conferindo o recorte…';
    try{
      if(file.size>report.source.bytes+1_000_000)throw Error('O tamanho não corresponde ao I/Q do relatório.');
      const raw=new Uint8Array(await file.arrayBuffer());
      const read=(offset,length)=>new TextDecoder().decode(raw.subarray(offset,offset+length)).split('\0')[0];
      let data=raw;
      if(file.name.toLowerCase().endsWith('.sigmf')){
        data=null;
        for(let start=0,entries=0;start+512<=raw.length&&entries<128;entries++){
          const name=read(start,100),lengthText=read(start+124,12).trim();
          if(!name||!/^\d+$/.test(lengthText)||/[89]/.test(lengthText))break;
          const length=parseInt(lengthText,8),from=start+512;
          if(from+length>raw.length)break;
          if(name.endsWith('.sigmf-data')){data=raw.subarray(from,from+length);break;}
          start=from+512*Math.ceil(length/512);
        }
      }
      if(!data||data.length!==report.source.bytes)throw Error('O tamanho não corresponde ao I/Q do relatório.');
      const digest=await crypto.subtle.digest('SHA-256',data);
      const hash=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
      if(hash!==report.source.sha256)throw Error('O SHA-256 diverge. A medição foi recusada.');
      const iq=new Int8Array(data.buffer,data.byteOffset,data.byteLength);
      const {rate,centerHz}=report.source,{low,high}=report.parameters;
      const pairs=iq.length/2,baseHz=centerHz-rate/2;
      let size=256;
      while(size<4096&&size*2<=pairs&&rate/size>(high-low)/8)size*=2;
      const first=Math.ceil((low-baseHz)*size/rate),end=Math.ceil((high-baseHz)*size/rate);
      const count=Math.min(64,Math.floor(pairs/size)),power=new Float64Array(size);
      const weights=Float64Array.from({length:size},(_,i)=>.5-.5*Math.cos(2*Math.PI*i/(size-1)));
      for(let block=0;block<count;block++){
        const start=Math.round(block*(pairs-size)/Math.max(1,count-1));
        const re=new Float64Array(size),im=new Float64Array(size);
        for(let i=0,j=0;i<size;i++){
          re[j]=iq[(start+i)*2]*weights[i]/128;im[j]=iq[(start+i)*2+1]*weights[i]/128;
          let bit=size>>1;
          for(;bit&&(j&bit);bit>>=1)j^=bit;
          j^=bit;
        }
        for(let span=2;span<=size;span*=2){
          const half=span/2;
          for(let bin=0;bin<half;bin++){
            const angle=-2*Math.PI*bin/span,c=Math.cos(angle),s=Math.sin(angle);
            for(let i=bin;i<size;i+=span){
              const j=i+half,x=re[j]*c-im[j]*s,y=re[j]*s+im[j]*c;
              re[j]=re[i]-x;im[j]=im[i]-y;re[i]+=x;im[i]+=y;
            }
          }
        }
        for(let i=0;i<size;i++){
          const bin=(i+size/2)%size;
          power[i]+=re[bin]**2+im[bin]**2;
        }
      }
      let top=first,total=0;
      const noise=[];
      for(let bin=0;bin<size;bin++){
        if(bin>=first&&bin<end){total+=power[bin];if(power[bin]>power[top])top=bin;}
        else if(bin<first-2||bin>=end+2)noise.push(power[bin]);
      }
      noise.sort((a,b)=>a-b);
      const ratio=count===1?Math.LN2:(1-1/(9*count))**3;
      const floor=noise[Math.floor(noise.length/2)]*(end-first)/ratio;
      const snr=noise.length>=8&&floor>0&&total>floor?10*Math.log10((total-floor)/floor):null;
      if(ticket===generation)output.textContent='SHA-256 conferido · pico '+(total>0?baseHz+top*rate/size+' Hz':'indisponível')+
        ' · SNR '+(snr===null?'indisponível':snr.toFixed(1)+' dB')+' · '+count+' janelas.';
    }catch(error){if(ticket===generation)output.textContent=error.message;}
  };
}