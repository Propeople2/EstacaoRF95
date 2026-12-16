using System.Buffers.Binary;
using System.IO.Compression;

static class NoaaHrptAvhrr
{
    const int Width = 2048, FrameBytes = 11090 * 2, EarthDataByte = 750 * 2;
    const int MaxLines = 2048;
    static readonly byte[] sync = [0x84,2,0x6F,1,0x5C,3,0x9D,1,0x0F,2,0x95,0];
    static readonly (string Band, int Column, bool? Is3A)[] bands =
        [("1",0,null),("2",1,null),("3a",2,true),("3b",2,false),("4",3,null),("5",4,null)];
    public static string WriteImages(string folder, CancellationToken cancellation)
    {
        var path = Path.Combine(folder,"noaa_hrpt.raw16");
        if (!File.Exists(path)) return "NOAA HRPT: nenhum quadro recuperado.";
        using var input = File.OpenRead(path);
        if (input.Length == 0) return "NOAA HRPT: nenhum quadro recuperado.";
        if (input.Length > (long)FrameBytes * MaxLines || input.Length % FrameBytes != 0)
            throw new InvalidDataException("Saída NOAA HRPT truncada ou acima do limite de linhas.");

        var frame = new byte[FrameBytes];
        var lines = new List<long>();
        var mode3a = new List<bool>();
        while (input.Position < input.Length)
        {
            cancellation.ThrowIfCancellationRequested();
            var start = input.Position;
            input.ReadExactly(frame);
            if (!frame.AsSpan(0,sync.Length).SequenceEqual(sync)) continue;
            lines.Add(start);
            mode3a.Add((frame[12] & 1) != 0);
        }
        if (lines.Count == 0) return "NOAA HRPT: nenhum quadro com sincronismo íntegro.";

        var target = Directory.CreateDirectory(Path.Combine(folder,"rf95-avhrr")).FullName;
        foreach (var band in bands)
        {
            var present = band.Is3A is bool mode ? mode3a.Count(value => value == mode) : lines.Count;
            if (present == 0) continue;
            var alpha = present != lines.Count;
            var row = new byte[1 + Width * (alpha ? 4 : 2)];
            using var compressed = new MemoryStream();
            using (var encoder = new ZLibStream(compressed,CompressionLevel.Fastest,leaveOpen:true))
            {
                for (int i = 0; i < lines.Count; i++)
                {
                    cancellation.ThrowIfCancellationRequested();
                    var valid = band.Is3A is null || band.Is3A.Value == mode3a[i];
                    if (valid)
                    {
                        input.Position = lines[i];
                        input.ReadExactly(frame);
                        for (int x = 0; x < Width; x++)
                        {
                            var count = BinaryPrimitives.ReadUInt16LittleEndian(frame.AsSpan(EarthDataByte+2*(5*x+band.Column)));
                            if (count > 1023) throw new InvalidDataException("Contagem AVHRR fora dos 10 bits.");
                            var offset = 1+x*(alpha ? 4 : 2);
                            BinaryPrimitives.WriteUInt16BigEndian(row.AsSpan(offset),(ushort)(count<<6));
                            if (alpha) BinaryPrimitives.WriteUInt16BigEndian(row.AsSpan(offset+2),ushort.MaxValue);
                        }
                    }
                    else Array.Clear(row);
                    encoder.Write(row);
                }
            }
            PngRaster.Write(Path.Combine(target,$"AVHRR-{band.Band}.png"),Width,lines.Count,16,alpha ? (byte)4 : (byte)0,compressed);
        }
        return $"NOAA HRPT: {lines.Count} linhas com sincronismo íntegro de {input.Length/FrameBytes} quadros. Contagens AVHRR sem projeção.";
    }

}
