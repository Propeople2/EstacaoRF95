export async function measureChainInput({iq}){
  const digest=await crypto.subtle.digest('SHA-256',iq);
  let peak=0,railComponents=0,railPairs=0;
  for(let at=0;at<iq.length;at+=2){
    const i=iq[at],q=iq[at+1];
    const iRail=i===-128||i===127,qRail=q===-128||q===127;
    railComponents+=Number(iRail)+Number(qRail);
    railPairs+=Number(iRail||qRail);
    peak=Math.max(peak,Math.abs(i),Math.abs(q));
  }
  return {sha256:Array.from(new Uint8Array(digest),value=>value.toString(16).padStart(2,'0')).join(''),
    encoding:'ci8',components:iq.length,railComponents,railPairs,peak};
}

export function describeChain(input,protocol,detected,passed,error=null){
  if(error)return {stage:'decoder-error',message:error};
  if(protocol?.inputProblem)return {stage:'input',message:protocol.inputProblem};
  if(input.peak===0)return {stage:'input',message:'I/Q sem amplitude no trecho selecionado.'};
  if(protocol?.signalState==='ambiguous-pi')
    return {stage:'output',message:'Grupos válidos, mas a identificação RDS ficou ambígua.'};
  if(detected)return passed===false?
    {stage:'reference',message:'Saída obtida, mas o texto esperado não foi localizado.'}:
    {stage:'complete',message:'O decodificador entregou uma saída.'};
  if(protocol?.crcPassed>0)return {stage:'output',message:'Integridade confirmada sem saída compatível com o perfil.'};
  if(protocol?.crcRejected>0)return {stage:'integrity',message:'Candidatos sincronizados rejeitados pelo FCS.'};
  if(protocol?.synchronized===false)return {stage:'synchronization',message:'Nenhum quadro candidato foi sincronizado.'};
  if(protocol?.crcPassed===0)return {stage:'synchronization-or-integrity',message:'Nenhum grupo válido. O motor não separa falta de sincronismo de falha de CRC neste caso.'};
  return {stage:'decoder',message:'Sem saída. O motor não informa a etapa interna da falha.'};
}
