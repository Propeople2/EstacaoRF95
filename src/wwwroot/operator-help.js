// Deterministic offline actions. Only an explicit user instruction can propose a change.
function recordingCommand(q,question){
  const invalid={type:'invalid125'};
  if(question.includes('?'))return invalid;
  if(/^(?:(?:cancele|cancelar|cancela|pare|parar) (?:a )?gravacao|(?:cancel|stop) (?:the )?recording)$/.test(q))return {type:'cancel125'};
  const english=q.startsWith('record ');
  const trigger=english
    ? /^record (?:i\/?q )?(?:when (?:there is activity|activity is detected|(?:the )?signal (?:exceeds|goes above|rises above|is above) ([1-9]\d?) ?%)|on activity)(?:,? (?:with )?(.+))?$/
    : /^grav(?:e|a|ar) (?:i\/?q )?quando (?:houver atividade|detectar atividade|(?:o )?sinal (?:passar de|ultrapassar|exceder|ficar acima de) ([1-9]\d?) ?%)(?:,? (?:com )?(.+))?$/;
  const match=q.match(trigger);
  if(!match)return invalid;
  const result={type:'record125',level:match[1]?Number(match[1]):null,preMs:null,postMs:null};
  if(match[2]){
    const timing=english?/^(0|125|250|500|750) ?ms (before|after)$/:/^(0|125|250|500|750) ?ms (antes|depois)$/;
    for(const part of match[2].split(english?' and ':' e ')){
      const windowMatch=part.match(timing);
      if(!windowMatch)return invalid;
      const field=['antes','before'].includes(windowMatch[2])?'preMs':'postMs';
      if(result[field]!==null)return invalid;
      result[field]=Number(windowMatch[1]);
    }
  }
  return result.preMs===0&&result.postMs===0?invalid:result;
}

export function parseCommand(question){
  const q=question.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim()
    .replace(/[.?!]+$/,'').replace(/\s+/g,' ').replace(/^(por favor,? |please )/,'');
  if(/^(?:grav(?:e|a|ar)|record|(?:cancele|cancelar|cancela|pare|parar) (?:a )?gravacao|(?:cancel|stop) (?:the )?recording)\b/.test(q))return recordingCommand(q,question);
  if(/^(desfazer( (o )?(ajuste|volume|ultimo ajuste))?|undo( (volume|last change))?)$/.test(q))return {type:'undo'};
  if(/^(cancelar?|pare|parar|stop|cancel)( (a |the )?(busca|scan|search|varredura)( fm)?)?$/.test(q))return {type:'cancel'};
  const m=q.match(/^(?:(?:ajust(?:e|ar)|coloc(?:a|ar)|ponha|defin(?:a|ir)|set|change) (?:o |the )?)?(?:volume(?: geral)?|master volume) (?:para |em |a |to |at )?(\d{1,3})\s*%?$/);
  if(m)return {type:'volume',value:Number(m[1])};
  if(/^(?:quero (?:ouvir|escutar)|ouvir|bus(?:ca|car|que)|procure|procurar|procura|encontr(?:e|ar|a)|ache|achar|sintoniz(?:e|ar|a)|find|play|search for|scan for|listen to) (?:(?:uma?|a|an|the) )?(?:fm|radio(?: fm)?|emissora(?: fm)?|estacao fm|fm (?:station|radio|radio station))$/.test(q))return {type:'fm'};
  if(/^(?:como (?:ouvir|escutar|buscar|procurar|encontrar|sintonizar)|how (?:to|do i) (?:listen to|find|tune)) (?:uma? |a |an )?(?:radio(?: fm)?|fm(?: station| radio)?|emissora fm)$/.test(q))return {type:'help',key:'FM'};
  const topic=q.replace(/^(?:(?:o |pra |para )?que (?:e |faz |serve )?|como (?:uso|usar|funciona) |explique |explica |what (?:is|does) |how (?:do i use|does) |explain )(?:(?:o|a|the) )?(?:(?:botao|controle) )?/,'')
    .replace(/(?: button)?(?: do| work| serve| faz)?$/,'').toUpperCase();
  if(manual.some(x=>x[0]===topic))return {type:'help',key:topic};
  return null;
}
export const manual=[
  ['FM','Na Busca de Sinais, escolha FM. A busca compara duas varreduras de 88 a 108 MHz e testa o áudio. Use Parar para cancelar. A identificação depende de dados como RDS.','In Signal Search, choose FM. The scan compares two sweeps from 88 to 108 MHz and tests the audio. Use Stop to cancel. Identification needs evidence such as RDS.'],
  ['SKIP','As setas percorrem a lista indicada entre elas. Em Revisão, o rádio continua na sintonia atual. No Rádio Clássico, confira se escolheu catálogo, memória ou resultados RX.','The arrows step through the list shown between them. Review keeps the current tuning. In Classic Radio, check whether you selected the catalog, memory or RX results.'],
  ['HOLD','Segurar pausa o avanço da lista. Use Liberar para voltar a navegar.','Hold pauses list navigation. Select Release to continue.'],
  ['SQUELCH','Silencia o áudio abaixo do limiar. Se o sinal aparece sem som, reduza Squelch aos poucos e confira o volume.','Mutes audio below the threshold. If you see a signal but hear nothing, lower Squelch gradually and check volume.'],
  ['MUTE','Silencia ou restaura o volume geral. A ponte RTL tem um volume próprio em Receptores.','Mutes or restores master volume. The RTL bridge also has its own volume in Receivers.'],
  ['RDS','No Rádio Clássico, sintonize uma FM em WFM e use Ler RDS do I/Q. O código PI e o nome PS vêm dos grupos decodificados.','In Classic Radio, tune FM in WFM and read RDS from I/Q. PI and PS come from decoded groups.'],
  ['LOCK','Bloqueia a sintonia. Desative LOCK antes de ajustar a frequência ou de iniciar uma busca que precise mudar de canal.','Locks tuning. Release LOCK before adjusting frequency or starting a scan that changes channels.'],
  ['I/Q','A captura guarda amostras do sinal. Use Arquivo para carregar uma gravação e Programas para verificar quais leitores aceitam a entrada.','A capture stores signal samples. Use Archive to load a recording and Programs to check compatible readers.'],
  ['AUTO','Na lista de resultados, AUTO avança no intervalo indicado. Use Parar para interromper. Na IA Local, AUTO ler picos analisa a janela ao vivo ou faz capturas sucessivas.','On a result list, AUTO steps at the shown interval. Use Stop to interrupt. In Local AI, AUTO read peaks analyzes a live window or takes successive captures.'],
  ['AGC','O controle automático de ganho compensa variações de nível. Para comparar amplitudes, mantenha os mesmos ajustes nas medições.','Automatic gain control compensates for level changes. Keep the same settings when comparing amplitudes.']
];

