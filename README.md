<div align="center">

# Estação RF 95

**A software-defined radio workbench for Windows, with the feel of a classic receiver.**

Windows x64 &nbsp; · &nbsp; Beta 0.970.153 R2 &nbsp; · &nbsp; English + Português &nbsp; · &nbsp; Simulation included

[**Download the beta**](https://github.com/Propeople2/EstacaoRF95/releases/tag/v0.970.153-r2) &nbsp; · &nbsp; [**See all 16 panels**](docs/screenshots/) &nbsp; · &nbsp; [**Report a bug**](https://github.com/Propeople2/EstacaoRF95/issues/new?template=bug.md) &nbsp; · &nbsp; [**Ler em português**](README.pt-BR.md)

[**Browse source code**](https://github.com/Propeople2/EstacaoRF95/tree/main/src) · [**Download source ZIP**](https://github.com/Propeople2/EstacaoRF95/archive/refs/heads/main.zip) · [Build instructions](#build-the-public-core) · [16 wallpapers](docs/wallpapers/)

[![Classic Radio showing the tuning dial, dual frequency displays, spectrum and waterfall](docs/screenshots/EN/02-Radio-Classico.png)](docs/screenshots/EN/02-Radio-Classico.png)

*Classic Radio in simulation. Click any screenshot to open it at full resolution.*

</div>

## From a peak on the spectrum to a signal you can hear

Estação RF 95 brings radio tuning, spectrum analysis, recording and signal decoding into one desktop interface. Start with a simulated signal, open a saved I/Q recording, or connect a compatible SDR receiver. Turn the dial, watch the signal move across the spectrum and use the waterfall to see how it changes over time.

| [![Signal Search](docs/screenshots/EN/01-Busca-de-Sinais.png)](docs/screenshots/EN/01-Busca-de-Sinais.png) | [![Aircraft](docs/screenshots/EN/03-Avioes.png)](docs/screenshots/EN/03-Avioes.png) |
|---|---|
| **Find a signal** · Sweep a band, compare peaks and inspect promising frequencies. | **Follow aircraft** · Explore ADS-B positions, tracks, altitude and speed. |
| [![Satellites](docs/screenshots/EN/04-Satelites.png)](docs/screenshots/EN/04-Satelites.png) | [![Maritime](docs/screenshots/EN/05-Maritima.png)](docs/screenshots/EN/05-Maritima.png) |
| **Plan a satellite pass** · Browse orbital data and explore telemetry tools. | **Explore maritime traffic** · Inspect AIS messages and vessel positions. |
| [![Workbench](docs/screenshots/EN/08-Bancada.png)](docs/screenshots/EN/08-Bancada.png) | [![Weather](docs/screenshots/EN/06-Clima.png)](docs/screenshots/EN/06-Clima.png) |
| **Inspect a recording** · Revisit samples, examine waveforms and compare results. | **Read weather data** · Explore weather imagery and sensor measurements. |

The illustrated panels use demonstration data. Live results depend on your antenna, receiver, location and the signal format. The station also includes amateur radio tools, a recording archive, a local AI assistant and an experimental TV panel. The assistant can help interpret observations. Check its suggestions against decoder output. Live Brazilian digital TV reception through HackRF is still experimental.

## Try it without an antenna

1. [Download the Windows x64 installer](https://github.com/Propeople2/EstacaoRF95/releases/download/v0.970.153-r2/RF95-Beta153-R2-Windows-x64.exe) and [check its SHA-256](#verify-your-download). The installer is **unsigned**. Install into an empty folder and launch **Abrir-Estacao-RF95.cmd**.
2. Select **Simulation** and **First signal**. Choose **EN** if the interface opens in Portuguese.
3. Open **Classic Radio**. Turn the tuning dial, change the step size and try **SKIP**. Watch the frequency display and waterfall as you tune.
4. Save a favorite, reopen the station and check whether it comes back. [Tell us what happened](https://github.com/Propeople2/EstacaoRF95/issues/new?template=bug.md).

### Bring your own receiver

| Receiver | Connection | Beta status |
|---|---|---|
| HackRF One | Native integration | USB driver required |
| ADALM-Pluto | Native integration | Check the device connection and supported range |
| RTL-SDR, Airspy, LimeSDR | SoapySDR | Experimental. Use one device per driver |

For SoapySDR, open **Equipment**, select **Detect receivers**, then **Adapt to receiver**. Check the frequency and sample rate before starting. Hardware validation is still in progress. Please include your model and driver version when reporting a problem.

## Downloads

| File | When to use it |
|---|---|
| [Windows x64 installer](https://github.com/Propeople2/EstacaoRF95/releases/download/v0.970.153-r2/RF95-Beta153-R2-Windows-x64.exe) | Fresh installation with bundled runtime, examples, receiver tools and local chat model |
| [Upgrade package](https://github.com/Propeople2/EstacaoRF95/releases/download/v0.970.153-r2/RF95-Beta153-R2-Atualizacao-142-147.zip) | Beta 142 or portable 147 only. Close the station and server, back up, extract separately and run **Atualizar-RF95.cmd**. Select the folder containing **app** and **runtime**. Keep the original for rollback. |
| [Screenshot collection](https://github.com/Propeople2/EstacaoRF95/releases/download/v0.970.153-r2/RF95-Beta153-Capturas.zip) | 32 screenshots in English and Portuguese, 2560 × 1440 |
| [16 desktop wallpapers](https://github.com/Propeople2/EstacaoRF95/releases/download/v0.970.153-r2/RF95-Wallpapers-EN-1440p.zip) | English interface in simulation mode, 2560 × 1440 PNG |
| [SHA-256 checksums](SHA256SUMS.txt) | Compare all four downloads |

[![Broadcast TV wallpaper](docs/wallpapers/16-TV-Aberta.png)](docs/wallpapers/)

[Browse the wallpaper collection →](docs/wallpapers/)

## Verify your download

Open PowerShell in the download folder and run

```powershell
Get-FileHash .\RF95-Beta153-R2-Windows-x64.exe -Algorithm SHA256
```

Expected SHA-256 for the R2 installer

```text
8534944272022EB5B551E67C3A0ED6F614325041B98AF4FFB5CF7A478D56BCD8
```

A match confirms that the file matches the published checksum. It cannot establish that the program is safe. Keep Windows protections enabled. You can also inspect and compile the core yourself.

## Build the public core

On Windows x64, install the .NET 8 SDK and use a modern browser. Select **Code → Download ZIP**, extract the archive and run these commands from the directory containing this README.

```powershell
dotnet publish .\src\EstacaoRF95.csproj -c Release -o .\build
.\build\EstacaoRF95.exe
```

This builds the C# server and web interface for local testing. It does not reproduce the installer byte for byte. The packaged runtime, external receiver and decoder tools, binary sample fixtures and local chat model are separate. The private N100 SSH route is disabled in the public build.

[Server and API](src/Program.cs) · [Interface](src/wwwroot/app.js) · [Web dependencies and notices](src/wwwroot/vendor/) · [Packaging scripts and component list](packaging/)

## Help test the beta

[Open a bug report](https://github.com/Propeople2/EstacaoRF95/issues/new?template=bug.md) with your Windows version, receiver or simulation mode, steps to reproduce, expected behavior and actual result. Reports in English or Portuguese are welcome.

The interface uses a local server on 127.0.0.1 with a session-specific URL. Keep that link private. Remove names, addresses, coordinates, serial numbers and tokens from screenshots. Avoid posting raw recordings or complete diagnostic files.
