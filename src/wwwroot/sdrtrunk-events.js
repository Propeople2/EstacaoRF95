// Offline event logs emitted by SDRTrunk DecodeEventLogger.
const columns='TIMESTAMP DURATION_MS PROTOCOL EVENT FROM TO CHANNEL_NUMBER FREQUENCY TIMESLOT DETAILS EVENT_ID'.split(' ');

function csvRows(text){
  const rows=[];
  let row=[],value='',quoted=false,closed=false;
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(quoted){
      if(c!=='"'){value+=c;continue;}
      if(text[i+1]==='"'){value+='"';i++;continue;}
      quoted=false;closed=true;continue;
    }
    if(c===',' || c==='\r' || c==='\n'){
      row.push(value);value='';closed=false;
      if(c===',')continue;
      if(c==='\r' && text[i+1]==='\n')i++;
      if(row.length>1||row[0])rows.push(row);
      if(rows.length>20001)throw Error('Limite de 20 mil eventos por arquivo.');
      row=[];continue;
    }
    if(closed || (c==='"' && value))throw Error('Aspas inválidas no CSV SDRTrunk.');
    if(c==='"')quoted=true;
    else value+=c;
  }
  if(quoted)throw Error('Campo entre aspas truncado no CSV SDRTrunk.');
  if(row.length||closed||value){row.push(value);rows.push(row);}
  if(rows.length>20001)throw Error('Limite de 20 mil eventos por arquivo.');
  return rows;
}

function eventUtc(stamp,offset){
  if(!/^\d{4}(:\d{2}){5}$/.test(stamp))throw Error('Data SDRTrunk inválida.');
  const [year,month,day,hour,minute,second]=stamp.split(':').map(Number);
  const date=new Date(Date.UTC(year,month-1,day,hour,minute,second));
  if(date.getUTCFullYear()!==year||date.getUTCMonth()!==month-1||date.getUTCDate()!==day||
    hour>23||minute>59||second>59)throw Error('Data SDRTrunk inválida.');
  return new Date(date.getTime()-offset*60000).toISOString();
}

export function readTrunkEvents(text,offsetMinutes){
  if(!Number.isInteger(offsetMinutes)||Math.abs(offsetMinutes)>840)throw Error('Informe o fuso da gravação em minutos a partir do UTC.');
  const [header,...records]=csvRows(text.replace(/^\uFEFF/,''));
  if(!header || header.join(',')!==columns.join(','))throw Error('Cabeçalho do DecodeEventLogger incompatível.');
  const events=[];
  let skipped=0;
  for(const [index,cells] of records.entries()){
    if(cells.length!==columns.length)throw Error('Registro SDRTrunk incompleto na posição '+(index+1)+'.');
    const [stamp,duration,protocol,event,,to,channel,mhz,slot,,eventId]=cells;
    if(!['APCO-25','APCO-25 P2'].includes(protocol)||!['Group Call','Encrypted Group Call'].includes(event)){skipped++;continue;}
    const freq=mhz.replace(',','.'),slotMatch=/^TS:([12])$/.exec(slot),groupMatch=/^(\d{1,5})$|\((\d{1,5})\)$/.exec(to.trim());
    if((duration && (!/^\d{1,10}$/.test(duration))) || (freq && (!/^\d+(\.\d{1,6})?$/.test(freq)||Number(freq)<=0||Number(freq)>6000)) ||
      (slot&&!slotMatch))throw Error('Duração, frequência ou slot inválido no evento '+(index+1)+'.');
    const group=groupMatch?Number(groupMatch[1]??groupMatch[2]):null;
    events.push({record:index+1,eventId,localTime:stamp,utc:eventUtc(stamp,offsetMinutes),
      durationMs:duration?Number(duration):null,protocol,group:group!==null&&group<=65535?group:null,
      channel,frequencyHz:freq?Math.round(Number(freq)*1e6):null,slot:slotMatch?Number(slotMatch[1]):null,
      protected:event==='Encrypted Group Call'});
  }
  return {offsetMinutes,events,skipped};
}

export function trunkGrantIndex(control){
  const index=new Map();
  for(const row of control?.rows??[]){
    if(!['grant','explicit'].includes(row.kind))continue;
    for(const call of row.calls??[]){
      if(!call.channel?.downlinkHz)continue;
      const slot=call.channel.slot==null?'':call.channel.slot+1;
      const key=[call.group,call.channel.downlinkHz,slot].join('/');
      const match=index.get(key)??{count:0,protected:false};
      match.count++;
      match.protected||=call.protectedService;
      index.set(key,match);
    }
  }
  return index;
}

export function matchTrunkGrant(event,index){
  if(event.protected)return 'Serviço protegido';
  if(event.group===null||event.frequencyHz===null)return 'Identificação insuficiente';
  const match=index.get([event.group,event.frequencyHz,event.slot??''].join('/'));
  if(!match)return 'Sem concessão correspondente';
  if(match.protected)return 'Concessão protegida no controle';
  return 'Grupo, frequência e slot compatíveis';
}

export function trunkRecording(capture){
  if(!capture?.archiveId||!Number.isFinite(Date.parse(capture.time))||!Number.isSafeInteger(capture.rate)||
    capture.rate<=0||!Number.isFinite(capture.frequency)||!capture.iq?.length)
    throw Error('Reabra uma gravação própria do Arquivo com taxa, sintonia e UTC.');
  if((capture.sessionClipOrigin?.parts?.length??0)>1)
    throw Error('Escolha uma parte contínua da gravação no Arquivo.');
  return {archiveId:capture.archiveId,source:capture.source,utc:capture.time,rate:capture.rate,
    centerHz:Math.round(capture.frequency*1e6),firstSample:capture.firstSample??0,samples:capture.iq.length/2};
}

export function readDsdGroups(text){
  const groups=[],keys=new Set();
  let skipped=0;
  for(const [index,line] of text.replace(/^\uFEFF/,'').split(/\r?\n/).entries()){
    if(!line.trim()||line.trimStart().startsWith(';'))continue;
    // Whitespace before the quoted alias is customary in DSDPlus.groups.
    const head=/^\s*([^,]+),([^,]+),([^,]+),([^,]*),([^,]*),([^,]*),([^,]*),\s*("(?:[^"]|"")*")\s*$/.exec(line);
    if(!head)throw Error('Registro DSDPlus.groups inválido na linha '+(index+1)+'.');
    const [protocol,network,number,priority,override,hits,timestamp]=head.slice(1,8).map(v=>v.trim());
    if(protocol!=='P25'){skipped++;continue;}
    const group=Number(number);
    if(!network||network.length>64||!/^\d{1,5}$/.test(number)||group>65535||[priority,override,hits,timestamp].some(v=>v.length>80))
      throw Error('Rede, grupo ou metadados inválidos na linha '+(index+1)+'.');
    const key=network+'/'+group;
    if(keys.has(key))throw Error('Grupo P25 duplicado na rede '+network+'.');
    keys.add(key);groups.push({protocol,network,group,priority,override,hits,timestamp,alias:head[8].slice(1,-1).replaceAll('""','"')});
    if(groups.length>20000)throw Error('Limite de 20 mil grupos por arquivo.');
  }
  return {groups,skipped};
}
export function writeDsdGroups(groups){
  return '; DSD+ group records\r\n'+groups.map(g=>[g.protocol,g.network,g.group,g.priority,g.override,g.hits,g.timestamp,
    '"'+g.alias.replaceAll('"','""')+'"'].join(', ')).join('\r\n')+'\r\n';
}

export function alignTrunkEvent(event,recording,grant){
  if(!recording)return {status:'Sem gravação vinculada'};
  if(event.protected||grant==='Concessão protegida no controle')return {status:'Serviço protegido'};
  if(!event.frequencyHz||!Number.isFinite(event.durationMs)||event.durationMs<=0)return {status:'Dados insuficientes'};
  if(Math.abs(event.frequencyHz-recording.centerHz)+6250>recording.rate*.5)return {status:'Fora da banda gravada'};
  const offsetMs=Date.parse(event.utc)-Date.parse(recording.utc);
  // The event logger drops the fraction of a second. Include the full possible
  // start interval and the reported duration, intersected with recorded I/Q.
  const begin=Math.max(0,Math.ceil(offsetMs*recording.rate/1000));
  const end=Math.min(recording.samples,Math.ceil((offsetMs+1000+event.durationMs)*recording.rate/1000));
  if(begin>=end)return {status:'Fora do horário gravado'};
  return {status:'Sobreposição possível',firstSample:recording.firstSample+begin,endSampleExclusive:recording.firstSample+end,
    startUtc:new Date(Date.parse(recording.utc)+1000*begin/recording.rate).toISOString(),timestampResolutionMs:1000};
}
