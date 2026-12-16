using System.Globalization;
using System.Text.Json;

sealed class RadioDecoders(RadioTools tools)
{
    static readonly IReadOnlyDictionary<string,string?> SensorProtocols = new Dictionary<string,string?>(StringComparer.Ordinal)
    {
        ["auto"] = null,
        ["prologue"] = "3",
        ["nexus"] = "19",
        ["acurite590"] = "163"
    };

    public static bool SupportsSensorProfile(string profile) => SensorProtocols.ContainsKey(profile);

    public static string? Validate(string kind, long frequency, int rate, long? bytes)
    {
        if (kind is not ("sensors" or "ais")) return "Decodificador ausente na fila de processamento.";
        if (bytes is null or < 2 or > 16_000_000 || bytes % 2 != 0 ||
            frequency is < 1_000_000 or > 6_000_000_000 || rate is < 24_000 or > 20_000_000)
            return "Use I/Q de até 16 MB com frequência e taxa válidas. Recorte arquivos maiores antes de decodificar.";
        if (kind == "ais" && (Math.Abs(frequency - 162_000_000L) > 1000 || rate < 96_000))
            return "Use uma captura I/Q centrada em 162,000 MHz, de 96 kS/s ou mais.";
        return null;
    }

    public async Task<object> Decode(string kind, Stream input, long frequency, int rate, CancellationToken cancellation, string profile = "auto")
    {
        var sensors = kind == "sensors";
        var file = Path.Combine(Path.GetTempPath(), $"rf95-{Guid.NewGuid():N}." + (sensors?"cu8":"cs8"));
        try
        {
            await using (var target = File.Create(file))
            {
                var buffer = new byte[65536];
                int length;
                while ((length = await input.ReadAsync(buffer, cancellation)) > 0)
                {
                    if (sensors)
                        for (var i = 0; i < length; i++) buffer[i] ^= 128;
                    await target.WriteAsync(buffer.AsMemory(0, length), cancellation);
                }
            }
            var sampleRate=rate.ToString(CultureInfo.InvariantCulture);
            if (sensors)
            {
                if (!SensorProtocols.TryGetValue(profile, out var protocol))
                    throw new ArgumentException("Perfil de sensor desconhecido.");
                string[] filter = protocol is null ? [] : ["-R", protocol];
                var result = await tools.Run("rtl_433",
                    [..filter, "-r", file, "-f", frequency.ToString(CultureInfo.InvariantCulture), "-s", sampleRate,
                        "-M", "level", "-M", "protocol", "-M", "time:rel", "-F", "json"],
                    TimeSpan.FromSeconds(15), cancellation);
                var decoded=new List<JsonElement>();
                foreach (var line in Lines(result.Output))
                {
                    if (!line.StartsWith('{')) continue;
                    try
                    {
                        using var document=JsonDocument.Parse(line);
                        decoded.Add(document.RootElement.Clone());
                    }
                    catch (JsonException) { }
                }
                return new { decoded, profile, log=result.Diagnostics };
            }
            var marine = await tools.Run("AIS-catcher",
                ["-r", "CS8", file, "-s", sampleRate, "-o", "1", "-go", "SOXR", "on"],
                TimeSpan.FromSeconds(18), cancellation);
            var messages=Lines(marine.Output)
                .Where(line=>line.StartsWith("!AIVDM,")||line.StartsWith("!AIVDO,")).Take(2000).ToArray();
            return new { messages, log=marine.Diagnostics };
        }
        finally { File.Delete(file); }
    }

    static string[] Lines(string text) =>
        text.Split('\n', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);
}

