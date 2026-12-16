// Only compact scan observations survive, never I/Q or audio.
export function coverage148(frame){
  const bins=new Set(),n=frame.values?.length||0;
  for(let i=0;i<n;i++){
    if(frame.covered&&!frame.covered[i]||!Number.isFinite(frame.values[i]))continue;
    const hz=frame.centersHz?frame.centersHz[i]:88e6+(i+.5)*20e6/n;
    if(hz>=88e6&&hz<108e6)bins.add(Math.floor((hz-88e6)/200000));
  }
  return bins;
}
export function identity148(first,last){
  if(first.pi&&last.pi&&first.pi!==last.pi)return null;
  const pi=last.pi||first.pi||'';
  const repeated=!!first.pi&&first.pi===last.pi;
  const name=repeated&&first.station===last.station?first.station:'';
  return {pi,repeated,station:name||(repeated?'PI '+pi:'')};
}
const reasons=new Map([
 ['Confira a amostra e a taxa de WFM.','Check WFM sample and rate.'],
 ['Canal na borda. Centralize a frequência.','Channel at edge. Center the frequency.'],
 ['Aguarde pelo menos 80 ms de I/Q.','Wait for at least 80 ms of I/Q.'],
 ['Portadora fora do centro do canal.','Carrier off center.'],
 ['Predomínio de ruído na demodulação.','Noise dominates demodulation.'],
 ['Sem áudio útil neste trecho.','No usable audio in this excerpt.'],
 ['Áudio fraco em relação ao ruído.','Audio weak relative to noise.']
]);
export function showScan148(scan,t,catalog){
  const d=document.createElement('dialog');
  d.id='scanReport148';d.setAttribute('aria-labelledby','scanTitle148');
  d.translate=false;
  const add=(tag,text,parent=d)=>{
    const el=document.createElement(tag);el.textContent=text;parent.append(el);return el;
  };
  const close=add('button',t('Fechar','Close'));close.onclick=()=>d.close();
  add('h2',t('Resumo da busca FM','FM scan report')).id='scanTitle148';
  add('p',scan.source+' · '+new Date(scan.at).toLocaleString(t('pt-BR','en-US'))+' · 88–108 MHz · '+(scan.town||t('Todo MS','All MS')));
  add('p',t('Setores de 200 kHz com amostras nas duas passagens','200 kHz sectors sampled in both passes')+' · '+scan.coverage+'/100');
  add('p',t('Picos persistentes','Persistent peaks')+' '+scan.total+'   ·   '+t('Testados','Tested')+' '+scan.rows.length+'   ·   '+t('Revisitados','Revisited')+' '+scan.rows.filter(x=>x.second).length+'   ·   '+t('Na fila','Queued')+' '+scan.rows.filter(x=>x.accepted).length);
  if(scan.coverage<100)add('p',t('Cobertura incompleta. Confira a conexão e repita a varredura.','Incomplete coverage. Check the connection and scan again.'));
  if(scan.rows.length<scan.total)add('p',t('Busca rápida interrompida após encontrar áudio. Use FM local para testar os demais candidatos.','Quick search stopped after finding audio. Use Local FM to test the remaining candidates.'));
  if(!scan.rows.some(x=>x.accepted))add('p',scan.intent?t('Tente qualquer FM ou repita mais tarde.','Try any FM or repeat later.'):t('Confira a antena VHF, o ganho e a conexão antes de repetir.','Check the VHF antenna, gain and connection before retrying.'));
  add('p',t('O catálogo mostra possibilidades na mesma frequência. A busca mede áudio e compara o código PI do RDS em duas escutas.','Catalog entries are possibilities on the same frequency. The scan checks audio and compares the RDS PI code across two listens.'));
  if(scan.rows.length){
    const table=add('table',''),header=add('tr','',table);
    for(const label of ['MHz',t('Áudio 1 / 2','Audio 1 / 2'),'RDS',t('Resultado','Result'),t('Catálogo MS','MS catalog')])add('th',label,header);
    for(const row of scan.rows){
      const tr=add('tr','',table),id=identity148(row.first,row.second||{});
      add('td',row.frequency.toLocaleString(t('pt-BR','en-US'),{minimumFractionDigits:1,maximumFractionDigits:1}),tr);
      add('td',[row.first,row.second].map(v=>v?v.audible?v.score+'/100':'×':'—').join(' / '),tr);
      add('td',!id?t('PI divergente','PI mismatch'):id.repeated?id.station+' · 2/2':id.pi?'PI '+id.pi+' · 1/2':'—',tr);
      const reason=row.reason;
      add('td',row.accepted?t('Na fila','Queued'):!id?t('PI mudou','PI changed'):row.content?t('Trecho diferente ou incerto','Different or uncertain excerpt'):t(reason,reasons.get(reason)||'Audio not confirmed'),tr);
      const matches=catalog.filter(x=>x[1]==='FM'&&(!scan.town||x[0]===scan.town)&&Math.abs(x[2]-row.frequency)<1e-6);
      add('td',matches.map(x=>x[0]+' · '+x[4]).join(' / ')||'—',tr);
    }
  }
  d.onclose=()=>d.remove();document.body.append(d);d.showModal();
}
