# Estação RF 95

**Rádio definido por software para Windows x64** · Beta 0.970.153 R2 · Português e inglês

Explore o espectro, sintonize uma emissora e compare o que aparece na cascata com o que você ouve. O modo de simulação permite experimentar os painéis antes de conectar um receptor.

[Baixar a beta e conferir os hashes](https://github.com/Propeople2/EstacaoRF95/releases) · [32 capturas](docs/screenshots/) · [16 wallpapers](docs/wallpapers/) · [Relatar um bug](https://github.com/Propeople2/EstacaoRF95/issues/new?template=bug.md) · [English](#english)

[**Ver código**](https://github.com/Propeople2/EstacaoRF95/tree/main/src) · [**Baixar código em ZIP**](https://github.com/Propeople2/EstacaoRF95/archive/refs/heads/main.zip) · [Como compilar](#compilar-sem-o-instalador)

[![Rádio Clássico em simulação](docs/screenshots/PT/02-Radio-Classico.png)](docs/screenshots/PT/02-Radio-Classico.png)

| Busca de Sinais | Aviões |
|---|---|
| [![Busca](docs/screenshots/PT/01-Busca-de-Sinais.png)](docs/screenshots/PT/01-Busca-de-Sinais.png) | [![Aviões](docs/screenshots/PT/03-Avioes.png)](docs/screenshots/PT/03-Avioes.png) |
| **Satélites** | **Clima** |
| [![Satélites](docs/screenshots/PT/04-Satelites.png)](docs/screenshots/PT/04-Satelites.png) | [![Clima](docs/screenshots/PT/06-Clima.png)](docs/screenshots/PT/06-Clima.png) |

As imagens mostram dados de demonstração. Os 16 wallpapers mostram a interface em inglês em PNG de 2560 × 1440.

## Primeiro teste

1. Em [Releases](https://github.com/Propeople2/EstacaoRF95/releases), escolha **RF95-Beta153-R2-Windows-x64.exe** para uma instalação nova. Confira a integridade antes de executar. Instale em uma pasta vazia. Use **Abrir-Estacao-RF95.cmd** na pasta instalada.
2. Selecione **Simulação → Primeiro sinal**. Experimente **Rádio Clássico**, altere a sintonia e use **SKIP**. Experimente salvar uma favorita e reabrir a estação.
3. Com uma placa compatível, confira a fonte em **Equipamento**. HackRF One e ADALM-Pluto têm integrações próprias. RTL-SDR, Airspy e LimeSDR são experimentais via SoapySDR. Use um aparelho por driver e tente **Detectar placas → Adaptar à placa**. Drivers USB podem ser necessários. A validação física de todos os modelos continua pendente.
4. Para atualizar a Beta 142 ou portátil 147, feche a estação e o servidor, faça backup e extraia o ZIP de atualização à parte. Execute **Atualizar-RF95.cmd** e selecione a pasta que contém `app` e `runtime`. O atualizador cria uma cópia nova. Para voltar, feche a nova e abra a original.

## Integridade e privacidade

O instalador **não tem assinatura digital**. O Windows pode exibir um alerta. Mantenha as proteções ativas. Se preferir, revise e compile o código abaixo. Para comparar o SHA-256, abra o PowerShell na pasta do download.

```powershell
Get-FileHash .\RF95-Beta153-R2-Windows-x64.exe -Algorithm SHA256
```

Valor esperado para R2

```text
8534944272022EB5B551E67C3A0ED6F614325041B98AF4FFB5CF7A478D56BCD8
```

Um hash igual identifica os bytes da distribuição. Ele sozinho não comprova a segurança do executável. O servidor da interface usa 127.0.0.1 em porta variável. Mantenha o link de sessão privado. Antes de anexar capturas em Issues, oculte identificadores, endereços, caminhos, horários e coordenadas pessoais.

## Compilar sem o instalador

Requisitos para o núcleo em Windows x64: SDK .NET 8 e navegador moderno. Baixe **Code → Download ZIP**, extraia e abra o PowerShell na pasta que contém este README.

```powershell
dotnet publish .\src\EstacaoRF95.csproj -c Release -o .\build
.\build\EstacaoRF95.exe
```

O projeto inclui o servidor C#, a interface web e os recursos visuais da beta. A compilação local serve para revisar e testar a interface e a simulação. Os exemplos binários de protocolo, ferramentas externas de recepção e decodificação, runtime empacotado e modelo de conversa não acompanham a compilação do núcleo. Para testar o conjunto distribuído, use a versão em Releases. A rota SSH privada do N100 está desativada na edição pública.

- [Servidor e rotas locais](src/Program.cs) · [Interface](src/wwwroot/app.js) · [Componentes web e licenças](src/wwwroot/vendor/)
- [Receita do instalador, scripts e lista de componentes](packaging/) · O arquivo Inno Setup pressupõe a distribuição montada. Este projeto não reproduz o instalador byte por byte.

## English

Explore the radio spectrum on Windows x64. Start with **Simulation** and try tuning, SKIP and favorites before connecting hardware. [Browse all 16 screens in both languages](docs/screenshots/) or [report a bug](https://github.com/Propeople2/EstacaoRF95/issues/new?template=bug.md).

The [beta installer](https://github.com/Propeople2/EstacaoRF95/releases) is unsigned. Compare its SHA-256 with the value above before running. Use an empty folder for a fresh install. The upgrade ZIP is for Beta 142 and portable 147 only. Back up your data first.

To inspect and build the public core yourself, use the two PowerShell commands above with the .NET 8 SDK. External decoders, binary sample files, the bundled runtime and the chat model are separate. Hardware support varies by driver. Screenshots use simulated data. Never post session links, private recordings or unredacted diagnostics.
