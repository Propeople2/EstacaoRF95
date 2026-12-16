// Match whole instrument labels only. Values and decoded messages are data.
const labels=new Map([
  ['Transições suaves compatíveis com filtragem gaussiana.','Smooth transitions consistent with Gaussian filtering.'],
  ['Dois níveis estáveis com transições rápidas no relógio de símbolos.','Two stable levels with fast transitions at the symbol clock.'],
  ['Sonda','Radiosonde'],
  ['Use ao menos 0,54 s de I/Q a 24 kS/s ou mais.','Use at least 0.54 s of I/Q at 24 kS/s or higher.'],
  ['Sem quadro íntegro no trecho.','No intact frame in this segment.'],
  ['Falha ao ler a telemetria.','Failed to read telemetry.'],
  ['Canal central com grupos RDS consistentes. A janela inteira pode conter outros sinais.','Consistent RDS groups on the center channel. The full window may contain other signals.'],
  ['Amostra CI8 curta ou taxa inválida.','Short CI8 sample or invalid sample rate.'],
  ['Nível insuficiente','Signal level too low'],
  ['Saturação acima de 3%','Clipping above 3%'],
  ['Sem evidência suficiente de uma modulação isolada.','Insufficient evidence of a single modulation.'],
  ['Duas ou mais hipóteses competem neste trecho.','Two or more hypotheses fit this segment.'],
  ['AFSK 1200 em FM com FCS AX.25 válido.','AFSK 1200 over FM with a valid AX.25 FCS.'],
  ['A portadora FM transporta os tons de áudio.','The FM carrier carries the audio tones.'],
  ['Dois estados de frequência com cadência regular. GFSK também é possível.','Two frequency states with regular timing. GFSK is also possible.'],
  ['Prefixo cíclico recorrente em blocos sucessivos.','Recurring cyclic prefix in successive blocks.'],
  ['Variação linear da frequência ao longo do trecho.','Linear frequency sweep across the segment.'],
  ['Dois níveis de envelope com temporização regular.','Two envelope levels with regular timing.'],
  ['Baixa coerência entre amostras. Ruído ou banda inadequada.','Low coherence between samples. Possible noise or unsuitable bandwidth.'],
  ['Sem pico distinto do fundo espectral.','No distinct peak above the noise floor.'],
  ['Resolução insuficiente. Recorte o canal e reduza a taxa.','Insufficient resolution. Isolate the channel and lower the sample rate.'],
  ['Portadora dominante, envelope variável e bandas laterais equilibradas.','Dominant carrier, varying envelope and balanced sidebands.'],
  ['Portadora estreita compatível com CW. Não comprova código Morse.','Narrow carrier consistent with CW. Morse code is unconfirmed.'],
  ['Saltos de fase incompatíveis com a largura medida.','Phase jumps inconsistent with the measured bandwidth.'],
  ['Relógio e dois estados com transições graduais. GFSK possível.','Clock and two states with gradual transitions. Possible GFSK.'],
  ['Envelope estável, sem evidência para separar FM estreita de FSK.','Steady envelope. Insufficient evidence to distinguish narrowband FM from FSK.'],
  ['Largura intermediária. Confira o desvio com mais áudio.','Intermediate bandwidth. Check deviation with a longer audio sample.'],
  ['Falha ao analisar o trecho I/Q.','Failed to analyze the I/Q segment.'],
  ['PI sem repetição no trecho.','PI did not repeat in this segment.'],
  ['Sem PI consistente no trecho.','No consistent PI in this segment.'],
  ['CRC completo','Full CRC'],
  ['Sem quadro com CRC completo.','No frame with a full CRC.'],
  ['FCS válido e posição APRS','Valid FCS and APRS position'],
  ['AX.25 válido sem posição APRS reconhecida.','Valid AX.25 frame without a recognized APRS position.'],
  ['Sem quadro AX.25 válido.','No valid AX.25 frame.'],
  ['posição e FCS válidos','Valid position and FCS'],
  ['Sem posição AIS com FCS válido nos canais cobertos.','No AIS position with a valid FCS on the covered channels.'],
  ['Cadência possível a 18 ppm','Possible timing match at 18 WPM'],
  ['Sem cadência consistente a 18 ppm no centro do canal.','No consistent timing at 18 WPM at the channel center.'],
  ['Requer CI8 a partir de 12 kS/s.','Requires CI8 at 12 kS/s or higher.'],
  ['Horário UTC da primeira amostra indisponível.','UTC timestamp unavailable for the first sample.'],
  ['Decodificador local sem sessão.','No local decoder session.'],
  ['Decodificador ocupado.','Decoder busy.'],
  ['Decodificador local indisponível.','Local decoder unavailable.'],
  ['Sem mensagem válida.','No valid message.'],
  ['Falha no preparo USB ou na leitura local.','USB preparation or local decoding failed.'],
  ['Autorize apenas exemplos locais ou seus próprios sensores.','Authorize only local examples or your own sensors.'],
  ['Confira a faixa, a taxa e o tamanho do I/Q CI8 (até 16 MB).','Check the band, sample rate and CI8 I/Q size (up to 16 MB).'],
  ['Decodificador indisponível ou captura rejeitada','Decoder unavailable or capture rejected'],
  ['Resposta inválida do decodificador.','Invalid decoder response.'],
  ['Integridade verificada pelo rtl_433','Integrity verified by rtl_433'],
  ['Três ou mais quadros idênticos de 36 bits conferidos no I/Q.','At least three identical 36-bit frames verified in the I/Q samples.'],
  ['Leitura sem integridade ou repetição comprovada.','Reading lacks verified integrity or repetition.'],
  ['Nenhuma leitura de sensor ambiental reconhecida neste trecho.','No environmental sensor reading recognized in this segment.'],
  ['Tempo de análise excedido.','Analysis timed out.'],
  ['Falha na leitura pelo decodificador local.','Local decoding failed.']
]);

function technicalLabel(part){
  return labels.get(part)??part
    .replace(/^Temporização e agrupamento de fase compatíveis com (.+)\.$/,'Timing and phase clustering consistent with $1.')
    .replace(/^Constelação e relógio compatíveis com (.+)\.$/,'Constellation and timing consistent with $1.')
    .replace(/^Envelope quase constante e largura espectral estimada em (\d+) Hz\.$/,'Nearly constant envelope and estimated bandwidth of $1 Hz.')
    .replace(/^([UL]SB) em relação à referência\. Confirme a referência da portadora\.$/,'$1 relative to the reference. Verify the carrier reference.')
    .replace(/^(\d+) grupos válidos$/,'$1 valid groups')
    .replace(/^(\d+) quadro\(s\)$/,(_,n)=>n+(n==='1'?' frame':' frames'))
    .replace(/^(\d+) pacote\(s\)$/,(_,n)=>n+(n==='1'?' packet':' packets'))
    .replace(/^Tipo (\d+)$/,'Type $1')
    .replace(/^(\d+) marcas, sem verificação de integridade\.$/,'$1 marks, integrity unchecked.')
    .replace(/^Trecho curto\. Use (\d+(?:[.,]\d+)?) s completos e alinhados em UTC\.$/,'Short segment. Use a full $1 s aligned to UTC.')
    .replace(/^Sem janela UTC completa de (\d+(?:[.,]\d+)?) s\.$/,'No complete $1 s UTC window.');
}

export function evidenceText128(text){
  if(typeof text!=='string')return text;
  const parts=text.split(' · ');
  for(let i=0;i<parts.length;i++){
    // The remainder is arbitrary FT4/FT8 payload, including any separators.
    const count=parts[i].match(/^(\d+) (?:mensagem\(ns\)|messages?)$/);
    if(count){
      parts[i]=count[1]+(count[1]==='1'?' message':' messages');
      break;
    }
    parts[i]=technicalLabel(parts[i]);
  }
  return parts.join(' · ');
}

