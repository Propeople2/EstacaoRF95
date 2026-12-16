using System.Buffers.Binary;
using System.Diagnostics;

internal sealed class TetraReferenceVoice(string executable)
{
    internal const int FrameBytes = 138 * 2;
    private const int ChannelWords = 432;
    private const int ChannelFrameBytes = ChannelWords * 2;
    private const int PaddedChannelWords = 690;
    private const int PcmBytesPerFrame = 240 * 2;
    private readonly SemaphoreSlim codecSlot = new(1);
    private readonly string channelExecutable = Path.Combine(Path.GetDirectoryName(executable)!, "cdecoder.exe");

    internal IResult Status() => Results.Ok(new { available = File.Exists(executable), channel = File.Exists(channelExecutable) });

    internal async Task<IResult> Decode(HttpRequest request, string? format, CancellationToken cancellation)
    {
        if (format is not (null or "chd" or "channel" or "test-channel"))
            return Results.BadRequest(new {error = "Formato de vetor ETSI desconhecido."});
        var airTest = format == "test-channel";
        var channel = format is "channel" or "test-channel";
        var stride = channel ? ChannelFrameBytes : FrameBytes;
        var limit = (airTest ? 17 : channel ? 3000 : 6000) * stride;
        if (request.ContentLength is not long length || length < stride || length > limit || length % stride != 0)
            return Results.BadRequest(new {error = $"Use um vetor ETSI com quadros completos de {stride} bytes."});
        if (!File.Exists(executable))
            return Results.Json(new {error = "Decodificador de referência ETSI ausente em app/tools/tetra/sdecoder.exe."}, statusCode:503);
        if (channel && !File.Exists(channelExecutable))
            return Results.Json(new {error = "Decodificador de canal ETSI ausente em app/tools/tetra/cdecoder.exe."}, statusCode:503);
        if (!await codecSlot.WaitAsync(0, cancellation))
            return Results.Json(new {error = "O decodificador ETSI já está processando um arquivo."}, statusCode:409);

        var folder = Path.Combine(Path.GetTempPath(), "rf95-tetra-" + Guid.NewGuid().ToString("N"));
        try
        {
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
            deadline.CancelAfter(TimeSpan.FromSeconds(20));
            var data = new byte[(int)length];
            await request.Body.ReadExactlyAsync(data, deadline.Token);
            // Each little-endian word contains one bit, including the bad-frame indicator.
            for (var i = 0; i < data.Length; i += 2)
                if (data[i] > 1 || data[i + 1] != 0)
                    return Results.BadRequest(new {error = "O arquivo contém palavras fora do formato ETSI little-endian."});

            Directory.CreateDirectory(folder);
            var input = Path.Combine(folder, "input.chd");
            var output = Path.Combine(folder, "output.pcm");
            var frames = data.Length / stride * (channel ? 2 : 1);
            if (channel)
            {
                var channelInput = Path.Combine(folder, "channel.bin");
                await File.WriteAllBytesAsync(channelInput, PackChannelVector(data), deadline.Token);
                if (!await RunDecoder(channelExecutable, channelInput, input, frames * FrameBytes, deadline.Token))
                    return Results.UnprocessableEntity(new {error = "O codec de canal não recuperou os quadros CHD esperados."});
                if (airTest)
                {
                    var decoded = await File.ReadAllBytesAsync(input, deadline.Token);
                    for (var frame = 0; frame < decoded.Length; frame += FrameBytes)
                        if (decoded[frame] != 0 || decoded[frame + 1] != 0)
                            return Results.UnprocessableEntity(new {error = "O codec de canal sinalizou um quadro de voz inválido (BFI)."});
                }
            }
            else await File.WriteAllBytesAsync(input, data, deadline.Token);
            var pcmLength = frames * PcmBytesPerFrame;
            if (!await RunDecoder(executable, input, output, pcmLength, deadline.Token))
                return Results.UnprocessableEntity(new {error = "O codec ETSI não produziu o PCM esperado para este vetor."});
            var wave = Pcm16Wave.Mono(pcmLength, 8000);
            await using var pcm = File.OpenRead(output);
            await pcm.ReadExactlyAsync(wave.AsMemory(44), deadline.Token);
            return Results.File(wave, "audio/wav");
        }
        catch (OperationCanceledException) when (!cancellation.IsCancellationRequested)
        {
            return Results.Json(new {error = "O codec ETSI excedeu o tempo limite."}, statusCode:408);
        }
        catch (EndOfStreamException)
        {
            return Results.BadRequest(new {error = "Arquivo ou saída do codec incompleta."});
        }
        finally
        {
            try { Directory.Delete(folder, recursive:true); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            codecSlot.Release();
        }
    }

    private static byte[] PackChannelVector(byte[] input)
    {
        var packed = new byte[input.Length / ChannelFrameBytes * 2 * PaddedChannelWords];
        for (int offset = 0, output = 0; offset < input.Length; offset += ChannelFrameBytes, output += 2 * PaddedChannelWords)
        {
            var frame = packed.AsSpan(output, 2 * PaddedChannelWords);
            for (var marker = 0; marker < 6; marker++)
                BinaryPrimitives.WriteUInt16LittleEndian(frame[(marker * 230)..], (ushort)(0x6b21 + marker));
            for (var bit = 0; bit < ChannelWords; bit++)
                BinaryPrimitives.WriteInt16LittleEndian(frame[(2 * (1 + bit + bit / 114))..],
                    input[offset + bit * 2] == 0 ? (short)127 : (short)-127);
        }
        return packed;
    }

    private static async Task<bool> RunDecoder(string decoder, string input, string output, int size, CancellationToken cancellation)
    {
        var command = new ProcessStartInfo(decoder) {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true
        };
        command.ArgumentList.Add(input);
        command.ArgumentList.Add(output);
        using var process = Process.Start(command) ?? throw new InvalidOperationException("O decodificador não abriu.");
        var discardOutput = process.StandardOutput.BaseStream.CopyToAsync(Stream.Null);
        var discardError = process.StandardError.BaseStream.CopyToAsync(Stream.Null);
        try { await process.WaitForExitAsync(cancellation); }
        finally
        {
            if (!process.HasExited)
            {
                try { process.Kill(); }
                catch (InvalidOperationException) when (process.HasExited) { }
                await process.WaitForExitAsync();
            }
            await Task.WhenAll(discardOutput, discardError);
        }
        return process.ExitCode == 0 && File.Exists(output) && new FileInfo(output).Length == size;
    }
}
