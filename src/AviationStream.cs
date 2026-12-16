using System.Diagnostics;
using System.Globalization;
using System.IO.Pipes;
using System.Net.WebSockets;
using System.Text.Json;

static class AviationStream
{
    // Each connection owns one demodulator, including its state across input blocks.
    static readonly SemaphoreSlim slots = new(2);

    public static async Task Handle(HttpContext context, string mode, string token)
    {
        var request = context.Request;
        if (request.Host.Host != "127.0.0.1" || request.Headers.Origin != $"http://{request.Host}" ||
            !context.WebSockets.IsWebSocketRequest || !context.WebSockets.WebSocketRequestedProtocols.Contains("rf95." + token))
        {
            context.Response.StatusCode = 403;
            return;
        }
        if (!long.TryParse(request.Query["center"], out var center) || !long.TryParse(request.Query["channel"], out var channel) ||
            !int.TryParse(request.Query["rate"], out var rate) || !AviationFileDecoder.Accepts(mode, center, channel, rate, 1024))
        {
            context.Response.StatusCode = 400;
            return;
        }
        if (!await slots.WaitAsync(0, context.RequestAborted))
        {
            context.Response.StatusCode = 409;
            return;
        }
        try
        {
            using var socket = await context.WebSockets.AcceptWebSocketAsync("rf95." + token);
            using var cancellation = CancellationTokenSource.CreateLinkedTokenSource(context.RequestAborted,
                context.RequestServices.GetRequiredService<IHostApplicationLifetime>().ApplicationStopping);
            try { await Decode(socket, mode, center, channel, rate, cancellation); }
            catch (Exception e) when (e is IOException or WebSocketException or OperationCanceledException or InvalidOperationException or System.ComponentModel.Win32Exception)
            {
                if (socket.State == WebSocketState.Open)
                {
                    using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(1));
                    try { await socket.CloseOutputAsync(WebSocketCloseStatus.InternalServerError, "Fluxo interrompido. Reabra a sessão.", timeout.Token); }
                    catch (Exception closeError) when (closeError is OperationCanceledException or WebSocketException) { }
                }
            }
        }
        finally { slots.Release(); }
    }

    static async Task Decode(WebSocket socket, string mode, long center, long channel, int rate, CancellationTokenSource cancel)
    {
        string pipeName = "rf95-rx-" + Guid.NewGuid().ToString("N");
        using var pipe = new NamedPipeServerStream(pipeName, PipeDirection.Out, 1, PipeTransmissionMode.Byte,
            PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
        var info = new ProcessStartInfo(Path.Combine(AppContext.BaseDirectory,"tools","xng","xng.exe"))
        {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true
        };
        foreach (var arg in new[]{"decode",@"\\.\pipe\" + pipeName,"-f","cs8","-m",mode,"-r",rate.ToString(CultureInfo.InvariantCulture),
                 "-c",center.ToString(CultureInfo.InvariantCulture),"--channels",channel.ToString(CultureInfo.InvariantCulture)+"Hz","--json","--decode-threads","2"})
            info.ArgumentList.Add(arg);
        using var process = Process.Start(info) ?? throw new IOException("O xng não iniciou.");
        using var sends = new SemaphoreSlim(1);
        async Task Send(object message)
        {
            var bytes = JsonSerializer.SerializeToUtf8Bytes(message);
            await sends.WaitAsync(cancel.Token);
            try { await socket.SendAsync(bytes.AsMemory(), WebSocketMessageType.Text, true, cancel.Token); }
            finally { sends.Release(); }
        }
        async Task ReadFrames()
        {
            while (await process.StandardOutput.ReadLineAsync(cancel.Token) is string line)
            {
                using var doc = JsonDocument.Parse(line);
                if (doc.RootElement.TryGetProperty("mode", out var value) && value.GetString()==mode)
                    await Send(new {kind="frame",frame=doc.RootElement});
            }
        }
        var errors = process.StandardError.BaseStream.CopyToAsync(Stream.Null, cancel.Token);
        var frames = ReadFrames();
        try
        {
            cancel.CancelAfter(TimeSpan.FromSeconds(10));
            await pipe.WaitForConnectionAsync(cancel.Token);
            await Send(new {kind="ready",mode,rate,center,channel});
            var block = new byte[1_048_576];
            long pairs=0;
            while (true)
            {
                cancel.CancelAfter(TimeSpan.FromSeconds(30));
                var count=0;
                ValueWebSocketReceiveResult part;
                do
                {
                    if (count==block.Length) throw new IOException("Bloco grande demais.");
                    part=await socket.ReceiveAsync(block.AsMemory(count),cancel.Token);
                    count+=part.Count;
                } while(!part.EndOfMessage && part.MessageType!=WebSocketMessageType.Close);
                if (part.MessageType==WebSocketMessageType.Close) return;
                if (part.MessageType==WebSocketMessageType.Text && count==3 && block.AsSpan(0,3).SequenceEqual("fim"u8)) break;
                if (part.MessageType!=WebSocketMessageType.Binary || count==0 || count%2!=0) throw new IOException("Bloco CI8 inválido.");
                await pipe.WriteAsync(block.AsMemory(0,count),cancel.Token);
                pairs+=count/2;
                await Send(new {kind="ack",pairs});
            }
            pipe.Dispose();
            await process.WaitForExitAsync(cancel.Token);
            await frames;
            if(process.ExitCode!=0)throw new IOException("O xng terminou com falha.");
            await Send(new {kind="end",pairs});
            await socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure,"Fim do fluxo",cancel.Token);
        }
        finally
        {
            cancel.Cancel();
            if(!process.HasExited)process.Kill(true);
            try { await Task.WhenAll(frames,errors); }
            catch(Exception e) when(e is OperationCanceledException or IOException or WebSocketException or JsonException) { }
        }
    }
}
