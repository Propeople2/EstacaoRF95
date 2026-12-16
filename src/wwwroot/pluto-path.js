const usbId=/\b0456:b673\b/i;
const interfaceName='[A-Za-z0-9_.:-]{1,24}';
const briefLink=new RegExp('^\\s*('+interfaceName+')\\s+(UP|DOWN|UNKNOWN|DORMANT|LOWERLAYERDOWN)\\b(.*)$','i');
const namedLink=new RegExp('^\\s*INTERFACE USB DO PLUTO:\\s*('+interfaceName+')\\s*$','im');
const routeDevice=new RegExp('^\\s*192\\.168\\.2\\.1\\s+.*?\\bdev\\s+('+interfaceName+')\\b','im');

export function inspectPlutoPath(input){
  const text=String(input??'').trim();
  if(!text||text.length>64_000)throw new Error('Cole o retorno do túnel ou do Pluto com até 64 mil caracteres.');
  const lines=text.split(/\r?\n/);
  const targetReachable=/^\s*DESTINO TCP ACESSIVEL\b/im.test(text);
  const targetFailed=/^\s*SSH AUTENTICADO.*(?:nao|não) abriu 192\.168\.2\.1:30431/im.test(text);
  const sshChannelFailure=/channel \d+: open failed: connect failed/i.test(text);
  const forwarded=/TUNEL SSH CONECTADO/i.test(text);
  const hostKey=/host key verification failed|remote host identification has changed|you have requested strict checking/i.test(text);
  const rejected=/permission denied \((?:publickey|password|keyboard-interactive)/i.test(text);
  const sshUnreachable=/ssh: connect to host .*?(?:connection refused|no route to host|connection timed out|network is unreachable)/i.test(text);
  const iioReady=/IIO context with \d+ attributes.*?(?:PlutoSDR|ad936[134])/is.test(text);
  const iioReset=/ERROR:\s*READ LINE:\s*-10054|Unknown error \(10054\)/i.test(text);
  const iioRefused=/Unable to create IIO context[^\n]*(?:10061|Connection refused)/i.test(text);
  const usbSeen=lines.some(line=>/^\s*Bus \d+ Device \d+:/i.test(line)&&usbId.test(line));
  const noUsbLink=/Sem interface de rede associada ao USB 0456:b673/i.test(text);
  const links=lines.map(line=>line.match(briefLink)).filter(Boolean);
  const named=namedLink.exec(text)?.[1];
  const usbCandidates=links.filter(link=>/^enx[\da-f]{12}$/i.test(link[1]));
  const fallback=!named&&usbSeen&&usbCandidates.length===1&&!noUsbLink?usbCandidates[0]:null;
  const link=named?links.find(item=>item[1]===named):fallback;
  const linkName=named??fallback?.[1]??null;
  const linkState=link?.[2].toUpperCase()??null;
  const hasIpv4=link?/(?:^|\s)(?:\d{1,3}\.){3}\d{1,3}\/\d{1,2}(?:\s|$)/.test(link[3]):null;
  const route=routeDevice.exec(text)?.[1]??null;
  const routeMissing=/RTNETLINK answers: Network is unreachable/i.test(text);
  const sshOk=targetReachable||targetFailed||sshChannelFailure||forwarded;
  const tcpFailed=targetFailed||sshChannelFailure;
  const tcpState=targetReachable&&tcpFailed?'inconsistent':targetReachable?'reachable':tcpFailed?'failed':'unknown';
  const facts={
    ssh:sshOk?'authenticated':hostKey?'host-key':rejected?'authentication':sshUnreachable?'unreachable':'unknown',
    usb:usbSeen||named?'detected':'unknown',usbInterface:linkName,association:named?'reported':fallback?'inferred':'unknown',
    linkState,hasIpv4,route:routeMissing?'unreachable':route?'reported':'unknown',tcp:tcpState,
    iio:iioReady?'identified':iioReset?'reset':iioRefused?'refused':'unknown'
  };
  let state='unknown';
  if(tcpState==='inconsistent'||iioReady&&(iioReset||iioRefused))state='mixed';
  else if(iioReady)state='iio-ready';
  else if(!sshOk&&hostKey)state='host-key';
  else if(!sshOk&&(rejected||sshUnreachable))state='ssh-failed';
  else if(targetReachable&&(iioReset||iioRefused))state='iio-failed';
  else if(targetReachable)state='tcp-ready';
  else if(usbSeen&&noUsbLink)state='usb-no-interface';
  else if(linkState==='DOWN'||linkState==='LOWERLAYERDOWN')state='usb-interface-down';
  else if(link&&hasIpv4===false&&(targetFailed||routeMissing))state='usb-no-ipv4';
  else if(linkName&&route&&linkName!==route&&targetFailed)state='route-mismatch';
  else if(routeMissing||targetFailed||sshChannelFailure)state='target-unreachable';
  else if(iioReset||iioRefused)state='iio-failed';
  return {state,facts};
}
