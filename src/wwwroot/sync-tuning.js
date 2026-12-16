export function planSynchronizedDial(mainHz,subHz,targetHz,receiverMinHz,receiverMaxHz,mainMinHz,mainMaxHz){
  if(![mainHz,subHz,targetHz,receiverMinHz,receiverMaxHz,mainMinHz,mainMaxHz].every(Number.isSafeInteger))
    return null;
  // Intersect the available movements of both VFOs, preserving the original gap.
  const minimum=Math.max(receiverMinHz-mainHz,receiverMinHz-subHz,mainMinHz-mainHz);
  const maximum=Math.min(receiverMaxHz-mainHz,receiverMaxHz-subHz,mainMaxHz-mainHz);
  if(minimum>0||maximum<0)return null;
  const delta=Math.min(maximum,Math.max(minimum,targetHz-mainHz));
  return {mainHz:mainHz+delta,subHz:subHz+delta,delta,limited:mainHz+delta!==targetHz};
}
