// Local file decoder only. The caller obtains consent for this particular snapshot.
const bands=[[433920000,1000000],[315000000,1000000],[868000000,2000000],[915000000,2000000]];
const failure=detail=>[{name:'rtl_433',confirmed:false,detail}];

// rtl_433 collapses repeated rows into one event. Independently check at least
// three consecutive identical 36-bit PPM words against the reported event.
function repetitions(iq,rate,prologue){
  let peak=0;
  for(let i=0;i<iq.length;i+=2)peak=Math.max(peak,iq[i]**2+iq[i+1]**2);
  if(peak<16)return [];
  const hits=[],threshold=peak*.25,unit=rate/1000;
  const near=(duration,ms)=>Math.abs(duration-unit*ms)<=unit*ms*.2;
  let start=-1,end=-1,first=-1,bits='',last='',count=0,origin=0;
  for(let i=0;i<=iq.length;i+=2){
    const n=i/2,on=i<iq.length&&iq[i]**2+iq[i+1]**2>=threshold;
    if(on&&start<0){
      if(end>=0){
        const gap=n-end;
        if(near(gap,prologue?2:1))bits+='0';
        else if(near(gap,prologue?4:2))bits+='1';
        else{
          if(!near(gap,prologue?9:4))count=0;
          bits='';first=n;
        }
      }else first=n;
      start=n;
    }else if(!on&&start>=0){
      if(!near(n-start,.5)||bits.length>36){
        bits='';end=-1;count=0;
      }else{
        end=n;
        if(bits.length===36){
          if(bits!==last||!count){last=bits;count=0;origin=first/rate;}
          if(++count===3)hits.push({bits,time:origin});
        }
      }
      start=-1;
    }
  }
  return hits;
}

function matches(row,{bits,time},prologue){
  const stamp=/^@(\d+(?:\.\d+)?)s$/.exec(row.time);
  if(!stamp||Math.abs(Number(stamp[1])-time)>.003)return false;
  const field=(start,length)=>parseInt(bits.slice(start,start+length),2);
  const base=prologue?4:0;
  if(prologue?field(0,4)!==row.subtype||field(13,1)!==row.button:field(24,4)!==15)return false;
  const temp=field(base+12,12)<<20>>20;
  return field(base,8)===row.id&&field(base+8,1)===row.battery_ok&&
    field(base+10,2)+1===row.channel&&temp/10===row.temperature_C&&
    field(28,8)===(row.humidity??0);
}

export async function sensorEvidence127(c,token){
  if(c?.authorized!==true||typeof token!=='string'||!token.trim())
    return failure('Autorize apenas exemplos locais ou seus próprios sensores.');
  const {iq,rate,frequency}=c,hz=Math.round(frequency*1e6);
  if(!(iq instanceof Int8Array)||!iq.length||iq.length%2||iq.length>16000000||
     !Number.isInteger(rate)||rate<24000||rate>20000000||!Number.isFinite(frequency)||
     !bands.some(([center,radius])=>Math.abs(hz-center)<=radius))
    return failure('Confira a faixa, a taxa e o tamanho do I/Q CI8 (até 16 MB).');
  const body=iq.slice();
  const params=new URLSearchParams({frequency:hz,rate,profile:'auto'});
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),20000);
  try{
    const response=await fetch('/api/decode/sensors?'+params,{
      method:'POST',headers:{'X-RF95-Token':token},body,signal:controller.signal,redirect:'error'
    });
    if(!response.ok)return failure('Decodificador indisponível ou captura rejeitada · HTTP '+response.status);
    const result=await response.json();
    if(!Array.isArray(result?.decoded))return failure('Resposta inválida do decodificador.');
    const cache=new Map(),rows=new Map();
    for(const r of result.decoded){
      if(!r||typeof r.model!=='string'||!Number.isInteger(r.protocol)||r.protocol<=0||
        !['temperature_C','temperature_F','humidity','pressure_hPa','wind_avg_km_h','rain_mm'].some(key=>Number.isFinite(r[key])))continue;
      const name=r.model.slice(0,64).replace(/[^A-Za-z0-9 ._+/-]/g,'');
      if(!name.trim()||rows.get(name)?.confirmed)continue;
      let detail='';
      if(typeof r.mic==='string'&&/^(?:CRC(?:-[0-9]+)?|CHECKSUM)$/i.test(r.mic))
        detail='Integridade verificada pelo rtl_433 · '+r.mic;
      else if((r.protocol===19&&/^Nexus-T(?:H)?$/.test(name))||(r.protocol===3&&name==='Prologue-TH')){
        const prologue=r.protocol===3;
        if(!cache.has(prologue))cache.set(prologue,repetitions(body,rate,prologue));
        if(cache.get(prologue).some(hit=>matches(r,hit,prologue)))
          detail='Três ou mais quadros idênticos de 36 bits conferidos no I/Q.';
      }
      if(detail){
        const units={temperature_C:'°C',temperature_F:'°F',humidity:'%',pressure_hPa:'hPa',wind_avg_km_h:'km/h',rain_mm:'mm'};
        const values=Object.entries(units).filter(([k])=>Number.isFinite(r[k])).map(([k,u])=>r[k]+' '+u);
        detail=values.join(' · ')+' · '+detail;
      }
      rows.set(name,{name,confirmed:!!detail,detail:detail||'Leitura sem integridade ou repetição comprovada.'});
    }
    return rows.size?[...rows.values()].sort((a,b)=>Number(b.confirmed)-Number(a.confirmed)).slice(0,16):
      failure('Nenhuma leitura de sensor ambiental reconhecida neste trecho.');
  }catch{
    return failure(controller.signal.aborted?'Tempo de análise excedido.':'Falha na leitura pelo decodificador local.');
  }finally{clearTimeout(timer);}
}
