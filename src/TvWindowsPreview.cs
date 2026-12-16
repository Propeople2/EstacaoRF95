using System.Diagnostics;

internal sealed class TvWindowsPreview(string executable)
{
    private const int PacketSize = 188;
    internal const int InputLimit = 12 * 1024 * 1024 / PacketSize * PacketSize;
    private const int OutputLimit = 4 * 1024 * 1024;

    private readonly SemaphoreSlim slots = new(1);

    public async Task<IResult> Convert(HttpRequest request, CancellationToken cancellation)
    {
        if (!OperatingSystem.IsWindows() || !File.Exists(executable))
            return Results.Json(new {error = "Prévia do Windows indisponível neste pacote."}, statusCode:501);
        if (request.ContentLength is not long size || size < 5 * PacketSize || size > InputLimit || size % PacketSize != 0 ||
            request.ContentType != "video/mp2t")
            return Results.BadRequest(new {error = "Envie um trecho MPEG-TS de 188 bytes com até 12 MiB."});
        if (!await slots.WaitAsync(0, cancellation))
            return Results.Json(new {error = "Já há uma prévia do Windows em andamento."}, statusCode:409);

        var folder = Path.Combine(Path.GetTempPath(), "rf95-tv-" + Guid.NewGuid().ToString("N"));
        try
        {
            var packet = new byte[PacketSize];
            var input = Path.Combine(folder, "input.ts");
            var output = Path.Combine(folder, "preview.mp4");
            Directory.CreateDirectory(folder);
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
            deadline.CancelAfter(TimeSpan.FromSeconds(16));
            await using (var archive = File.Create(input))
            {
                for (var remaining = size; remaining > 0; remaining -= PacketSize)
                {
                    await request.Body.ReadExactlyAsync(packet, deadline.Token);
                    if (packet[0] != 0x47 || (packet[3] & 0xc0) != 0)
                        return Results.BadRequest(new {error = "Fluxo MPEG-TS inválido ou com indicação de proteção."});
                    await archive.WriteAsync(packet, deadline.Token);
                }
            }
            var command = new ProcessStartInfo(executable) { UseShellExecute = false, CreateNoWindow = true };
            command.ArgumentList.Add(input);
            command.ArgumentList.Add(output);
            using var converter = Process.Start(command) ?? throw new InvalidOperationException("Conversor não iniciado.");
            try
            {
                await converter.WaitForExitAsync(deadline.Token);
            }
            finally
            {
                if (!converter.HasExited)
                {
                    try {converter.Kill();}
                    catch (InvalidOperationException) when (converter.HasExited) { }
                    await converter.WaitForExitAsync(CancellationToken.None);
                }
            }
            if (converter.ExitCode != 0 || !File.Exists(output) || new FileInfo(output).Length is <= 0 or > OutputLimit)
                return Results.UnprocessableEntity(new {error = "O Windows não encontrou dois quadros de vídeo decodificáveis neste trecho."});
            return Results.File(await File.ReadAllBytesAsync(output, deadline.Token), "video/mp4");
        }
        catch (OperationCanceledException) when (!cancellation.IsCancellationRequested)
        {
            return Results.Json(new {error = "A prévia do Windows excedeu o tempo limite."}, statusCode:408);
        }
        catch (EndOfStreamException)
        {
            return Results.BadRequest(new {error = "O trecho de vídeo foi interrompido."});
        }
        finally
        {
            try { Directory.Delete(folder, recursive:true); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            slots.Release();
        }
    }
}
