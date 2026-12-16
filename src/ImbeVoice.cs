using System.Diagnostics;

internal static class ImbeVoice
{
    internal static async Task<IResult> Decode(HttpRequest request,string mode="imbe")
    {
        var stride=mode switch {"imbe"=>11,"dstar"=>9,"ysf49"=>7,_=>0};
        if (stride==0 || request.ContentLength is not long length || length < stride || length > 6000*stride || length % stride != 0)
            return Results.BadRequest(new { error = "Tamanho ou formato de quadros de voz inválido." });
        var cancel = request.HttpContext.RequestAborted;
        var bytes = new byte[(int)length];
        await request.Body.ReadExactlyAsync(bytes, cancel);
        var engine=mode=="imbe"?"imbe":"ambe";
        var file = Path.Combine(AppContext.BaseDirectory, "tools", engine, "rf95-"+engine+".exe");
        if (!File.Exists(file)) throw new InvalidOperationException("Leitor de voz ausente no portátil.");
        var start=new ProcessStartInfo(file){
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true,
            RedirectStandardOutput = true, RedirectStandardError = true
        };
        if(mode!="imbe")start.ArgumentList.Add(mode);
        using var child = Process.Start(start) ?? throw new InvalidOperationException("Falha ao abrir o leitor de voz.");
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        deadline.CancelAfter(TimeSpan.FromSeconds(30));
        using var stop = deadline.Token.Register(() => { try { if (!child.HasExited) child.Kill(true); } catch (InvalidOperationException) {} });
        var errors = child.StandardError.BaseStream.CopyToAsync(Stream.Null);
        try
        {
            await child.StandardInput.BaseStream.WriteAsync(bytes, deadline.Token);
            child.StandardInput.Close();
            var wave = Pcm16Wave.Mono(bytes.Length / stride * 320, 8000);
            try { await child.StandardOutput.BaseStream.ReadExactlyAsync(wave.AsMemory(44), deadline.Token); }
            catch(EndOfStreamException){return Results.UnprocessableEntity(new {error="Quadro de voz incompatível ou com erros de canal."});}
            await child.WaitForExitAsync(deadline.Token);
            if (child.ExitCode != 0) throw new InvalidDataException("Falha ao converter os quadros IMBE.");
            return Results.File(wave, "audio/wav");
        }
        finally
        {
            if (!child.HasExited) child.Kill(true);
            await child.WaitForExitAsync();
            await errors;
        }
    }
}
