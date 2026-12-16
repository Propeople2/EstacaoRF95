// Dialog-owned UI strings only. Preserve filenames, metadata and unknown device errors.
const labels=new Map(`Primeiro sinal=First signal
Testar sem antena=Test without antenna
Ouvir rádio FM=Listen to FM
Escolher pacote SigMF=Choose SigMF package
Avançado=Advanced
Frequência FM em MHz=FM frequency in MHz
Verificar fonte e ouvir=Check source and listen
Selecionar saída de áudio=Select audio output
Selecionar fonte de recepção=Select receiver source
Ajustar ganho de entrada=Adjust input gain
Ouvi o tom=I heard the tone
Abrir cascata da gravação=Open recording waterfall
Ir para o Arquivo=Go to Archive
Fechar=Close
Teste o áudio local, escolha uma frequência FM ou abra uma gravação I/Q em SigMF.=Test local audio, choose an FM frequency or open a SigMF I/Q recording.
Verificando o arquivo I/Q…=Checking the I/Q file…
Escolha um pacote .sigmf. Para I/Q bruto ou WAV, use o Arquivo.=Choose a .sigmf package. For raw I/Q or WAV, use Archive.
Este pacote tem vários canais ou segmentos. Use o Arquivo para escolher o I/Q.=This package has multiple channels or segments. Use Archive to choose the I/Q data.
O arquivo tem menos de 256 pares I/Q. Escolha uma gravação mais longa.=The file contains fewer than 256 I/Q pairs. Choose a longer recording.
Saída confirmada por você. Escolha Ouvir rádio FM para conferir a recepção.=You confirmed audio output. Choose Listen to FM to check reception.
Pare a recepção ativa para executar o teste de áudio.=Stop reception before running the audio test.
Aumente o Volume na barra inferior para ouvir o teste.=Turn up the volume on the bottom bar to hear the test.
Demonstração local. Você deve ouvir um tom de 660 Hz por dois segundos.=Local demo. You should hear a 660 Hz tone for two seconds.
Use a frequência de uma emissora da sua região e confira a fonte selecionada.=Enter a local station’s frequency and check the selected source.
Digite uma frequência entre 88 e 108 MHz.=Enter a frequency between 88 and 108 MHz.
A fonte atual é Demonstração. Escolha HackRF ou Pluto para ouvir FM ao vivo.=The current source is Demo. Choose HackRF or Pluto to listen to live FM.
Já existe uma operação em curso. Abra Avançado para acompanhá-la.=An operation is already running. Open Advanced to follow its progress.
Libere LOCK no painel Avançado para ajustar a estação.=Release LOCK in Advanced to tune the station.
O volume da estação está em zero. Confira a saída e aumente o volume.=The volume is at zero. Check the output and turn up the volume.
Verificando Pluto…=Checking Pluto…
Verificando HackRF…=Checking HackRF…
Receptor sem resposta. Confira a fonte e a conexão de dados.=No response from the receiver. Check the source and data connection.
Aguardando amostras I/Q…=Waiting for I/Q samples…
A recepção não iniciou. Confira a fonte.=Reception did not start. Check the source.
A sessão de recepção terminou. Confira a fonte antes de tentar novamente.=Reception ended. Check the source before trying again.
Ainda sem I/Q. Confira a conexão do receptor ou abra Avançado para ver o diagnóstico.=Still no I/Q. Check the receiver connection or open Advanced for diagnostics.
A entrada I/Q apresenta saturação. Reduza o ganho e observe novamente.=The I/Q input is clipping. Reduce the gain and check again.
I/Q recebido e áudio FM entregue ao navegador. Confirme no alto-falante ou fone.=I/Q received. The browser is playing FM audio. Check your speakers or headphones.
I/Q recebido. Aguardando áudio demodulado…=I/Q received. Waiting for demodulated audio…
Sem I/Q recente · sem áudio=No recent I/Q · no audio
Reconectando · aguardando I/Q=Reconnecting · waiting for I/Q
Saída de áudio suspensa=Audio output suspended
Volume zerado=Volume at zero
Squelch fechado=Squelch closed
Sem nível de áudio=No audio level
Sem áudio · fila vazia=No audio · empty queue
I/Q recebido · aguardando áudio=I/Q received · waiting for audio
Aguardando I/Q=Waiting for I/Q
Túnel do Pluto fechado=Pluto tunnel closed
Fluxo I/Q encerrado.=I/Q stream ended.
Fluxo sem amostras I/Q.=No I/Q samples in the stream.
SHA-512 não confere. O arquivo I/Q pode estar incompleto, alterado ou associado a outro metadado.=SHA-512 mismatch. The I/Q file may be incomplete, modified or paired with the wrong metadata.
Os dados do canal excedem a região de origem SigMF.=Channel data exceeds the SigMF source region.
O pacote tem um campo numérico TAR incompatível.=The package has an unsupported numeric TAR field.
Cabeçalho estendido PAX inválido.=Invalid extended PAX header.
Campo PAX sem valor.=Missing PAX field value.
Caminho TAR incompatível com importação local.=Unsupported TAR path for local import.
Escolha um arquivo .sigmf TAR de até 73,2 MB.=Choose a .sigmf TAR file up to 73.2 MB.
Cabeçalho TAR corrompido.=Corrupt TAR header.
Conteúdo TAR incompleto.=Incomplete TAR content.
Cabeçalho PAX acima de 1 MB.=PAX header exceeds 1 MB.
Caminho ou tamanho global PAX incompatível.=Unsupported global PAX path or size.
O pacote TAR contém um tipo de entrada incompatível.=The TAR package contains an unsupported entry type.
O pacote SigMF contém um componente duplicado.=The SigMF package contains a duplicate component.
Escolha um .sigmf íntegro com uma única gravação.=Choose an intact .sigmf package with a single recording.
O pacote precisa conter metadados e dados I/Q de mesmo nome dentro dos limites.=The package must contain matching metadata and I/Q files within the size limits.
JSON de metadados SigMF inválido.=Invalid SigMF metadata JSON.
Região de origem SigMF incompatível com o canal exportado.=The SigMF source region does not match the exported channel.
Contador de perdas da sessão inválido.=Invalid session loss counter.
Use SigMF I/Q de um canal com a captura no início dos dados e um tipo complexo do padrão.=Use single-channel SigMF I/Q with a standard complex data type and a capture starting at the first sample.
A quantidade de amostras I/Q no metadado RF95 é inválida.=The I/Q sample count in the RF95 metadata is invalid.`.split('\n').map(row=>row.split('=')));

export function firstLanguage131(value){
  if(typeof value!=='string')return value;
  if(labels.has(value))return labels.get(value);
  if(value.startsWith('Gravação I/Q · '))return value.replace(/^Gravação I\/Q · /,'I/Q recording · ')
    .replace(/ · SHA-512 conferido$/,' · SHA-512 verified').replace(/ · sem SHA-512 declarado$/,' · no SHA-512 provided');
  const size=/^I\/Q (incompleto|maior que o declarado)\. O metadado espera ([\d.]+) bytes e o arquivo contém ([\d.]+)\.$/.exec(value);
  if(size)return (size[1]==='incompleto'?'Incomplete I/Q.':'More I/Q than declared.')+
    ' Metadata specifies '+size[2].replaceAll('.',',')+' bytes, but the file contains '+size[3].replaceAll('.',',')+'.';
  return value;
}
