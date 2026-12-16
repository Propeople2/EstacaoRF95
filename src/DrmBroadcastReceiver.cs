using System.Diagnostics;
using System.Text;

static class DrmBroadcastReceiver
{
    public static async Task<IResult> Decode(HttpContext context, bool mdi = false)
    {
        var request = context.Request;
        if (request.ContentLength is not long size || size < 96_000 || size > 11_520_000 || size % 4 != 0)
            return Results.BadRequest(new { error = "Use 1 a 120 segundos de I/Q estéreo S16LE a 24 kS/s." });
        var executable = Path.Combine(AppContext.BaseDirectory, "tools", "drm", "rf95-drm.exe");
        if (!File.Exists(executable)) throw new InvalidOperationException("Receptor Dream 2.3 de arquivo ausente.");
        var cancel = context.RequestAborted;
        var scratch = Directory.CreateTempSubdirectory("rf95-drm-");
        try
        {
            var input = Path.Combine(scratch.FullName, "input.iq24");
            await using (var stream = File.Create(input))
                await request.Body.CopyToAsync(stream, cancel);
            if (new FileInfo(input).Length != size)
                return Results.BadRequest(new { error = "Captura DRM incompleta." });
            var info = new ProcessStartInfo(executable) {
                UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = scratch.FullName,
                RedirectStandardError = true, RedirectStandardOutput = true
            };
            if (mdi) info.ArgumentList.Add("--mdi");
            using var process = Process.Start(info) ?? throw new InvalidOperationException("Falha ao abrir o receptor DRM.");
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancel);
            deadline.CancelAfter(TimeSpan.FromSeconds(60));
            var stdout = process.StandardOutput.BaseStream.CopyToAsync(Stream.Null);
            var stderr = process.StandardError.BaseStream.CopyToAsync(Stream.Null);
            try { await process.WaitForExitAsync(deadline.Token); }
            catch (OperationCanceledException)
            {
                if (!process.HasExited) process.Kill(true);
                await process.WaitForExitAsync();
                cancel.ThrowIfCancellationRequested();
                throw new TimeoutException("O receptor DRM excedeu um minuto.");
            }
            finally { await Task.WhenAll(stdout, stderr); }
            if (process.ExitCode != 0)
                return Results.UnprocessableEntity(new { error = process.ExitCode switch {
                    3 => mdi ? "Nenhum multiplex DRM com sinalização FAC e SDC válidas no intervalo."
                        : "Nenhum serviço DRM com sinalização e áudio válidos no intervalo.",
                    4 => "Serviço com acesso condicionado.",
                    5 => "O serviço mudou dentro da captura. Selecione um intervalo contínuo.",
                    _ => "Falha no motor de recepção DRM por arquivo."
                } });
            if (mdi)
            {
                var recordings = scratch.EnumerateFiles("*.rsM").Take(2).ToArray();
                if (recordings.Length != 1 || recordings[0].Length is <12 or >16*1024*1024)
                    return Results.UnprocessableEntity(new { error = "O receptor não produziu um arquivo MDI único e válido." });
                return Results.File(await File.ReadAllBytesAsync(recordings[0].FullName, cancel), "application/octet-stream");
            }
            var service = await File.ReadAllLinesAsync(Path.Combine(scratch.FullName, "service.txt"), cancel);
            if (service.Length != 2 || !uint.TryParse(service[0], out var id) || service[1].Length is 0 or >128)
                throw new InvalidOperationException("O receptor DRM devolveu identificação inválida.");
            var wave = Path.Combine(scratch.FullName, "decoded.wav");
            if (new FileInfo(wave).Length is <=44 or >24_000_000)
                throw new InvalidOperationException("Não foi recuperado áudio PCM no intervalo suportado.");
            context.Response.Headers["X-RF95-Service-ID"] = id.ToString();
            context.Response.Headers["X-RF95-Service-Label"] = Convert.ToBase64String(Encoding.UTF8.GetBytes(service[1]));
            return Results.File(await File.ReadAllBytesAsync(wave,cancel), "audio/wav");
        }
        finally { scratch.Delete(true); }
    }
}
