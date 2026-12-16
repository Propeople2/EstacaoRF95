export function watchWebRx({port,read,update,present,clock=performance,schedule=setTimeout,unschedule=clearTimeout}){
  if(!Number.isInteger(port)||port<1||port>65535)throw Error('Porta local inválida.');
  const controller=new AbortController(),{signal}=controller;
  let timer,previous=null,failed=0,lastOk=null,identity=null;
  const history=[];
  function stop(){
    unschedule(timer);
    controller.abort();
  }
  async function poll(){
    if(signal.aborted)return;
    if(!present()){stop();return;}
    const start=clock.now();
    let status=null,error='',changed=false;
    try{
      const candidate=await read(port,signal);
      if(candidate.port!==port||!candidate.name?.trim()||!Array.isArray(candidate.profiles))
        throw Error('Resposta incompatível.');
      if(identity!==null&&identity!==candidate.name){
        changed=true;
        throw Error('O nome do receptor mudou. Confira a origem e consulte novamente.');
      }
      identity=candidate.name;
      status=candidate;
    }catch(e){error=e.message||'Consulta indisponível.';}
    if(signal.aborted)return;
    if(!present()){stop();return;}
    const latencyMs=Math.round(clock.now()-start),utc=new Date().toISOString();
    const state=changed?'changed':status?previous==='offline'?'recovered':'online':'offline';
    if(status){failed=0;lastOk=utc;}else failed++;
    previous=state;
    const retrySeconds=changed?null:failed?Math.min(60,5*2**Math.min(4,failed-1)):5;
    history.push({utc,state,latencyMs,profiles:status?.profiles.length??null});
    if(history.length>120)history.shift();
    if(changed)stop();
    update({status,error,history:[...history],port,lastOk,failed,state,latencyMs,retrySeconds});
    if(!signal.aborted)timer=schedule(poll,retrySeconds*1000);
  }
  queueMicrotask(poll);
  return stop;
}
