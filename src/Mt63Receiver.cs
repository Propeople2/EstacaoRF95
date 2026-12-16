using System.Diagnostics;
using System.Text;

static class Mt63Receiver
{
    public static async Task<IResult> Decode(HttpRequest request, CancellationToken cancellation)
    {
        if (request.ContentLength is not long length || length < 512 || length > 2_880_000 || length % 2 != 0)
            return Results.BadRequest(new { error = "Use PCM mono S16LE a 8 kHz, de 32 ms a 180 s." });
        if (!int.TryParse(request.Query["width"], out var width) || width is not (500 or 1000 or 2000) ||
            !int.TryParse(request.Query["depth"], out var depth) || depth is not (32 or 64) ||
            !int.TryParse(request.Query["center"], out var center) || center < 50+width/2 || center > 3900-width/2)
            return Results.BadRequest(new { error = "Confira o perfil MT63 e o centro da faixa de áudio." });
        var path = Path.Combine(AppContext.BaseDirectory, "tools", "mt63", "mt63-rx.exe");
        if (!File.Exists(path)) throw new InvalidOperationException("Leitor MT63 ausente no portátil.");
        var bytes = new byte[(int)length];
        await request.Body.ReadExactlyAsync(bytes, cancellation);
        var info = new ProcessStartInfo(path) { UseShellExecute=false, CreateNoWindow=true,
            RedirectStandardInput=true, RedirectStandardOutput=true };
        foreach (var value in new[] {width,depth,center}) info.ArgumentList.Add(value.ToString());
        using var child = Process.Start(info) ?? throw new InvalidOperationException("Falha ao iniciar o leitor MT63.");
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        deadline.CancelAfter(TimeSpan.FromSeconds(30));
        try
        {
            var output = child.StandardOutput.ReadToEndAsync(deadline.Token);
            await child.StandardInput.BaseStream.WriteAsync(bytes, deadline.Token);
            child.StandardInput.Close();
            await child.WaitForExitAsync(deadline.Token);
            var lines = (await output).Replace("\r","").Split('\n');
            if (child.ExitCode != 0 || lines.Length < 2 || !int.TryParse(lines[1], out var lockedBlocks))
                throw new InvalidOperationException("O motor MT63 não concluiu a leitura.");
            var payload = Convert.FromHexString(lines[0]);
            var text = Encoding.ASCII.GetString(payload.Where(c=>c is >=32 and <=126 or 9 or 10 or 13).ToArray());
            return Results.Ok(new { engine="MT63rx · Fldigi 4.2.13", width, depth, center, sampleRate=8000,
                samples=length/2, lockedBlocks, text, hex=lines[0] });
        }
        finally
        {
            if (!child.HasExited) { child.Kill(true); await child.WaitForExitAsync(); }
        }
    }
}
