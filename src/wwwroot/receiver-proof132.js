// Session observations only. No recording, serial number or station content leaves the receiver.
export function inspectPairs132(iq,expected){
  const pairs=iq?.length/2;
  if(!(iq instanceof Int8Array)||!Number.isSafeInteger(expected)||expected<1||pairs!==expected)
    return {state:'failed',reason:'length',pairs,expected};
  if(pairs<256)return {state:'limited',reason:'short',pairs};
  let changes=0,rails=0,count=0;
  // Contiguous windows avoid aliasing periodic test signals at a fixed stride.
  const size=Math.min(1024,Math.floor(pairs/4));
  for(let w=0;w<4;w++){
    const first=Math.floor((pairs-size)*w/3)*2;
    for(let j=first;j<first+size*2;j+=2){
      const i=iq[j],q=iq[j+1];
      if(j>first&&(i!==iq[j-2]||q!==iq[j-1]))changes++;
      rails+=Number(i===127||i===-128)+Number(q===127||q===-128);
      count++;
    }
  }
  const reason=changes<2?'flat':rails===count*2?'rails':'varying';
  return {state:reason==='varying'?'ok':'limited',reason,pairs,inspected:count,changes,railComponents:rails};
}

export function canHear132(s,block,params){
  return Boolean(s&&s.context?.state==='running'&&!s.retrying&&s.blocks>0&&s.id&&
    params.fresh&&params.single&&params.volume>0&&s.volume?.gain.value>0&&s.rxGate?.gain.value>0&&
    block?.start<=s.context.currentTime&&s.context.currentTime<block.end&&
    block.mode132===params.mode&&block.tuned===params.hz&&block.audio&&!block.audio.squelched&&
    Number.isFinite(block.audio.peak)&&block.audio.peak>=.001&&
    Number.isFinite(block.audio.rms)&&block.audio.rms>0);
}

export function receiverLog132(profiles){
  const stages=['module','device','iq','heard'];
  const rows=profiles.map(([preset,driver,rate],index)=>({index,preset,driver,nominalRate:rate||null}));
  function record(index,stage,observation){
    const row=rows[index];
    if(!row||!stages.includes(stage))return;
    const previous=row[stage];
    row[stage]={...observation,utc:new Date().toISOString()};
    if(stage==='iq'&&(!observation.sessionId||observation.state!=='ok'||
      ['sessionId','frequency','rate','route'].some(k=>previous?.[k]!==observation[k])))delete row.heard;
    if(stage==='device'){delete row.iq;delete row.heard;}
  }
  function module(driver,state,version){
    for(const row of rows)if(row.driver===driver)record(row.index,'module',{state,version});
  }
  function receive(index,driver,route,capture,expected,sessionId,engine){
    if(!rows[index]||rows[index].driver!==driver||driver==='rf95test')return;
    const {frequency,rate,iq}=capture;
    const check=inspectPairs132(iq,expected);
    if(!(Number.isFinite(frequency)&&frequency>0&&Number.isFinite(rate)&&rate>0))
      Object.assign(check,{state:'failed',reason:'metadata'});
    record(index,'iq',{...check,route,frequency,rate,sessionId,engine});
  }
  function heard(index,session,block,params){
    const iq=rows[index]?.iq;
    if(iq?.state!=='ok'||iq.sessionId!==session?.id||!canHear132(session,block,params))return false;
    record(index,'heard',{state:'ok',route:iq.route,sessionId:session.id,hz:params.hz,mode:params.mode,operator:true});
    return true;
  }
  function snapshot(){
    return {schema:'rf95.receiver-observations.1',utc:new Date().toISOString(),
      scope:'session',modelVerified:false,stagesIndependent:true,
      limits:['preset-is-not-model-id','varying-iq-is-not-a-station','listening-is-self-reported'],
      rows:rows.map(row=>({...row,...Object.fromEntries(stages.map(stage=>[stage,row[stage]?{...row[stage]}:{state:'pending'}]))}))};
  }
  return {record,module,receive,heard,snapshot};
}
