using System.Buffers.Binary;
using System.Globalization;

static class Nrsc5Receiver
{
    public const int Rate = 1488375;
    public const int MinimumBytes = 2 * Rate;
    public const int MaximumBytes = 24 * Rate;

    public static async Task<object> Decode(RadioTools tools, int program, Stream source, int length, CancellationToken cancellation)
    {
        var name = Path.Combine(Path.GetTempPath(), $"rf95-nrsc5-{Guid.NewGuid():N}");
        var input = name + ".cu8";
        var output = name + ".wav";
        try
        {
            await using (var target = new FileStream(input, FileMode.CreateNew, FileAccess.Write, FileShare.None, 65536, true))
            {
                await source.CopyToAsync(target, cancellation);
                if (target.Length != length) throw new InvalidOperationException("O arquivo I/Q chegou incompleto.");
            }
            var result = await tools.Run("nrsc5", ["-r", input, "-o", output, program.ToString(CultureInfo.InvariantCulture)],
                TimeSpan.FromSeconds(25), cancellation);
            var diagnostics = (result.Diagnostics + "\n" + result.Output).Split('\n', StringSplitOptions.TrimEntries);
            var station = FindField(diagnostics, "Station name: ");
            var slogan = FindField(diagnostics, "Slogan: ");
            var pcm = await ReadAudio(output, cancellation);
            return new { program, station, slogan, sampleRate = 44100, channels = 2, frames = pcm.Length / 4,
                wav = PackAudio(pcm) };
        }
        finally
        {
            File.Delete(input);
            File.Delete(output);
        }
    }

    static string? FindField(IEnumerable<string> lines, string prefix)
    {
        foreach (var line in lines)
        {
            var message = line.Length > 9 && line[2] == ':' && line[5] == ':' ? line[9..] : line;
            if (message.StartsWith(prefix, StringComparison.Ordinal)) return message[prefix.Length..].Trim();
        }
        return null;
    }

    static async Task<byte[]> ReadAudio(string output, CancellationToken cancellation)
    {
        var file = new FileInfo(output);
        if (!file.Exists || file.Length < 44)
            throw new InvalidOperationException("Nenhum áudio NRSC-5 recuperado para esse serviço no trecho.");
        if (file.Length > 4_000_000) throw new InvalidOperationException("O motor excedeu o limite de saída WAV.");
        return ExtractPcm(await File.ReadAllBytesAsync(output, cancellation));
    }

    static byte[] ExtractPcm(byte[] wave)
    {
        if (!wave.AsSpan(0, 4).SequenceEqual("RIFF"u8) || !wave.AsSpan(8, 4).SequenceEqual("WAVE"u8))
            throw new InvalidOperationException("O motor não retornou um WAV válido.");
        bool stereo = false;
        for (var start = 12; start <= wave.Length - 8;)
        {
            var id = wave.AsSpan(start, 4);
            var length = BinaryPrimitives.ReadUInt32LittleEndian(wave.AsSpan(start + 4));
            var data = start + 8;
            if (length > wave.Length - data) throw new InvalidOperationException("O WAV do motor veio truncado.");
            if (id.SequenceEqual("fmt "u8) && length >= 16)
            {
                var format = BinaryPrimitives.ReadUInt16LittleEndian(wave.AsSpan(data));
                var pcm = format == 1 || (format == 0xfffe && length >= 40 && wave.AsSpan(data + 24, 16)
                    .SequenceEqual(new Guid("00000001-0000-0010-8000-00aa00389b71").ToByteArray()));
                stereo = pcm && BinaryPrimitives.ReadUInt16LittleEndian(wave.AsSpan(data + 2)) == 2 &&
                    BinaryPrimitives.ReadInt32LittleEndian(wave.AsSpan(data + 4)) == 44100 &&
                    BinaryPrimitives.ReadUInt16LittleEndian(wave.AsSpan(data + 14)) == 16;
            }
            if (id.SequenceEqual("data"u8))
            {
                if (!stereo || length % 4 != 0) throw new InvalidOperationException("O WAV do motor tem formato incompatível.");
                var pcm = wave.AsSpan(data, (int)length);
                if (pcm.ContainsAnyExcept((byte)0)) return pcm.ToArray();
                break;
            }
            start = data + (int)(length + (length & 1));
        }
        throw new InvalidOperationException("Nenhum áudio NRSC-5 recuperado para esse serviço no trecho.");
    }

    static byte[] PackAudio(byte[] pcm)
    {
        var wave = Pcm16Wave.Create(pcm.Length, 44100, 2);
        pcm.CopyTo(wave, 44);
        return wave;
    }
}
