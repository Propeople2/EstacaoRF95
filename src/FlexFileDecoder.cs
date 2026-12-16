using System.Diagnostics;
using System.Security.Cryptography;

static class FlexFileDecoder
{
    public static async Task<IResult> Decode(HttpRequest request, CancellationToken cancellation)
    {
        if (request.ContentLength is not long size || size < 2 || size > 5_292_000 || size % 2 != 0)
            return Results.BadRequest(new { error = "Use PCM bruto mono S16LE a 22050 Hz, até dois minutos e com amostras completas." });
        var exe = Path.Combine(AppContext.BaseDirectory, "tools", "flex", "multimon-ng.exe");
        if (!File.Exists(exe)) throw new InvalidOperationException("Motor FLEX ausente no pacote.");
        var bytes = new byte[(int)size];
        await request.Body.ReadExactlyAsync(bytes, cancellation);
        if (bytes.AsSpan().StartsWith("RIFF"u8)) return Results.BadRequest(new { error = "A entrada espera PCM bruto, sem cabeçalho WAV." });
        var path = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString("N") + ".raw");
        try
        {
            await File.WriteAllBytesAsync(path, bytes, cancellation);
            var info = new ProcessStartInfo(exe) { UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true };
            foreach (var argument in new[] { "-q", "-a", "FLEX_NEXT", "-t", "raw", path }) info.ArgumentList.Add(argument);
            using var process = Process.Start(info) ?? throw new InvalidOperationException("Falha ao abrir o motor FLEX.");
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
            deadline.CancelAfter(TimeSpan.FromSeconds(30));
            try
            {
                var output = process.StandardOutput.ReadToEndAsync();
                var diagnostic = process.StandardError.ReadToEndAsync();
                await process.WaitForExitAsync(deadline.Token);
                var report = await output;
                var errors = await diagnostic;
                if (process.ExitCode != 0) throw new InvalidOperationException("Motor FLEX: " + errors.Trim());
                var messages = report.Split('\n').Select(line => line.TrimEnd('\r').Split('|', 9))
                    .Where(parts => parts.Length == 9 && parts[0] == "FLEX_NEXT")
                    .Select(parts => new { mode = parts[2], frame = parts[3], address = parts[4], type = parts[6], flags = parts[7], text = parts[8] }).ToArray();
                return Results.Ok(new { engine = "multimon-ng 1.6.1 FLEX_NEXT", sampleRate = 22050, samples = size / 2,
                    sha256 = Convert.ToHexString(SHA256.HashData(bytes)), messages });
            }
            catch (OperationCanceledException)
            {
                if (!process.HasExited) process.Kill(true);
                await process.WaitForExitAsync();
                cancellation.ThrowIfCancellationRequested();
                throw new TimeoutException("Tempo de leitura FLEX esgotado.");
            }
        }
        finally { File.Delete(path); }
    }
}
