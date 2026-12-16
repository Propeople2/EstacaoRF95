export const radioChecks=[
  ...[
    ['B','2121c33605748e68b287eb66acc7d493d960718a3cb07a4bf0e5b4f4b069277e'],
    ['C','3335578b757059049027058887983475dde3e561a1ba1d0cc293babaa2a0457d']
  ].map(([mode,sha256])=>({id:'js8-'+mode,title:'JS8 · submodo '+mode,file:'js8-'+mode+'.s16.gz',
    fixture:'Áudio de teste gerado a partir de 79 símbolos de referência',expected:'KN4CRD: TEST e zero quadros no silêncio',
    reference:{engine:'Codificador JS8Call · tons de teste',version:'2.3.1',platform:'Windows',mode,sha256,output:'KN4CRD: TEST'}})),
  ...[
    ['FT4','5e11a57fd394bbe092b3d9835ea32a8a8d2c423b9a2de14d54b46c30e7bfe4bf'],
    ['FT8','ee6f381a8223584e7fa1c40aa5f64c31683c98b68a2b0c47734f3cfd02d698f0']
  ].map(([mode,sha256])=>({id:mode.toLowerCase()+'-reference',title:mode+' · recepção por arquivo',
    file:mode.toLowerCase()+'-reference.wav.gz',fixture:'WAV sintético da estação, PCM mono a 12 kHz',
    expected:'Mensagem CQ K1ABC FN42 e zero mensagens no silêncio',
    reference:{engine:'Fixture sintética RF95',version:'Ensaio de recorte 0.398',platform:'Windows',
      mode,sha256,output:'CQ K1ABC FN42'}})),
  {id:'gps-ca-reference',file:'gps-ca-codes.bin',title:'GPS L1 C/A · PRN 1 a 32',
    fixture:'32 períodos completos gerados pela tabela de atrasos G2',expected:'32 fases recuperadas e PRN incorreto rejeitado',
    reference:{engine:'Recorrência independente de G1/G2 por atraso',version:'IS-GPS-200N, tabela 3-Ia',platform:'Python',
      mode:'GPS L1 C/A',source:'https://www.gps.gov/sites/default/files/2025-07/IS-GPS-200N.pdf',
      sha256:'a9be052f1e12986f72a212227e9d33a67ddad3b88604bf90aec199cd795dac1b',output:'32 fases de código'}},
  {id:'bsch-sync-reference',file:'bsch-sync-ci8.bin',title:'TETRA · sincronismo público em I/Q',
    fixture:'CI8 sintético RRC, 144 kS/s, desvio residual de 31 Hz e ruído',expected:'Duas identidades, um bit corrigido e silêncio sem bloco válido',
    reference:{engine:'Gerador independente NumPy',version:'BSCH 18 kBd',platform:'Windows',mode:'TETRA BSCH',
      sha256:'eb5f41ff94490fb93cde19c468036e4889432421bd83e370fab8d13db2778984',output:'999/321 e 999/16001'}},
  {id:'dab-layer2-reference',title:'DAB clássico · áudio Layer II',file:'dab-layer2-input.bin',
    fixture:'44 quadros MPEG sintéticos do multiplex de bancada',expected:'50.688 amostras mono a 48 kHz, SNR ≥ 70 dB e quadro truncado recusado',
    reference:{engine:'FFmpeg',version:'PCM de referência do ensaio 0.479',platform:'Windows',mode:'MPEG-1 Layer II',
      sha256:'bcc2a2afd457005452afb51b4e9bd5572b9e5c25926f78022ef7b45b40406b51',
      output:'06d75ac3ae12e963d246e2f4c58db409f19b6934e73e08549beb935e6130ac77'}},
  {
    "id": "nxdn-reference",
    "title": "NXDN · voz de grupo",
    "file": "control-nxdn.bin",
    "fixture": "Quadros de controle e áudio sintéticos",
    "expected": "PCM idêntico à conversão das palavras de origem",
    "reference": {
      "engine": "Codificador MMDVM / codec AMBE local",
      "version": "MMDVM-Host",
      "platform": "Windows",
      "mode": "nxdn",
      "output": "5e21868b480e37f31ee61a86e2ab1003b110ff11598b48553e7365b41bd423dc",
      "sha256": "0bcd87df86ec18ce2ceeabeadfa9babd2d68266ac840399ea0cd0b9bc61e1f4e"
    }
  },
  {
    "id": "dpmr-reference",
    "title": "dPMR · controle e voz",
    "file": "control-dpmr.bin",
    "fixture": "Quadros de controle e áudio sintéticos",
    "expected": "PCM idêntico à conversão das palavras de origem",
    "reference": {
      "engine": "Codificador sintético / codec AMBE local",
      "version": "FS2",
      "platform": "Windows",
      "mode": "dpmr",
      "output": "c3ce3c6455c9251ee5d1e6ea7dec196802dab29ecc0cb20986bbe2ba9a650c1e",
      "sha256": "c9cce7bdf3c097224e15b4120defac0f572737204e1fdea440c31088ddef3886"
    }
  },
  {
    "id": "tdma-reference",
    "title": "P25 fase 2 · I/Q e MAC",
    "file": "control-tdma.bin",
    "fixture": "I/Q sintético a 96 kS/s",
    "expected": "Três PDUs MAC com CRC válido",
    "reference": {
      "engine": "Gerador NumPy",
      "version": "RRC 6.000 Bd",
      "platform": "Windows",
      "mode": "tdma",
      "output": "1000dbf85ad810c1a06adbb283b0326e458d2817434fced9665b5117a2459b06",
      "sha256": "507e2ad6c7599428df4e3bd4cd7ed5035515a9b0c1db2e70b987bd3b3a16b389"
    }
  }
];
