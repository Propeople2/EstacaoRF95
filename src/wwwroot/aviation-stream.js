// A single local decoder keeps carrier, symbol and framing state for this input.
export function aviationStream({token,mode,rate,center,channel,source,originUtc,firstSample},update){
  const query=new URLSearchParams({rate,center,channel});
  const socket=new WebSocket('ws://'+location.host+'/stream/aviation/'+mode+'?'+query,'rf95.'+token);
  const state={mode,source,originUtc,firstSample,rate,center,channel,sent:0,confirmed:0,
    status:'Abrindo',complete:false,closed:false,frames:[],totalFrames:0};
  let ready=false,finishing=false;
  function fail(message){
    if(state.closed)return;
    state.closed=true;state.status=message;socket.close();update();
  }
  socket.onmessage=({data})=>{
    if(state.closed)return;
    let m;
    try{m=JSON.parse(data);}catch{fail('Resposta inválida do motor.');return;}
    if(m.kind==='ready'){ready=true;state.status='Recebendo';}
    else if(m.kind==='ack'){
      if(!Number.isSafeInteger(m.pairs)||m.pairs<state.confirmed||m.pairs>state.sent){fail('Confirmação de amostras incompatível.');return;}
      state.confirmed=m.pairs;
    }else if(m.kind==='frame'){
      if(m.frame?.mode!==mode||m.frame.decode?.crc_ok!==true)return;
      state.totalFrames++;state.frames.push(m.frame);
      if(state.frames.length>256)state.frames.shift();
    }else if(m.kind==='end'){
      if(m.pairs!==state.sent||m.pairs!==state.confirmed){fail('Fim do fluxo com amostras sem confirmação.');return;}
      state.closed=true;state.complete=true;state.status='Concluído';
    }
    update();
  };
  socket.onerror=()=>fail('Falha na conexão local com o decodificador.');
  socket.onclose=()=>{if(!state.closed)fail('Conexão encerrada antes do fim do fluxo.');};
  return {state,get ready(){return ready&&!state.closed&&!finishing;},
    push(iq,first){
      if(!this.ready)return false;
      if(state.firstSample===null)state.firstSample=first;
      if(first!==state.firstSample+state.sent){fail('Lacuna nas amostras. Inicie outra sessão.');return false;}
      if(state.sent-state.confirmed+iq.length/2>Math.max(rate,524288)*2){fail('Entrada interrompida por sobrecarga do decoder.');return false;}
      for(let n=0;n<iq.length;n+=1048576)socket.send(iq.subarray(n,n+1048576));
      state.sent+=iq.length/2;
      return true;
    },
    finish(){if(this.ready){finishing=true;state.status='Concluindo';socket.send('fim');update();}},
    stop:()=>fail('Interrompido pelo operador.'),fail};
}
