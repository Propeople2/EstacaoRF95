using System.IO.Compression;
using System.Security.Cryptography;
using System.Text.Json;

sealed record DualCaptureSource(string Name,string? Serial,int Rate,long Frequency,int Pairs,
    string DataFile,string MetadataFile,string Sha256);
sealed record DualCaptureManifest(Guid Id,string Clock,bool SampleSynchronizationVerified,DualCaptureSource[] Captures);

static class DualCaptureReplay
{
    public const int MaximumBytes=21_000_000;
    static readonly JsonSerializerOptions Json=new(JsonSerializerDefaults.Web);

    public static async Task<object> Read(Stream input,CancellationToken cancellation)
    {
        using var buffered=new MemoryStream();
        await input.CopyToAsync(buffered,cancellation);
        using var zip=new ZipArchive(buffered,ZipArchiveMode.Read);
        if(zip.Entries.Count!=5)throw new InvalidDataException("Escolha o ZIP de duas capturas exportado pela Estação.");
        var manifest=JsonSerializer.Deserialize<DualCaptureManifest>(await Member(zip,"sessao.json",8192,cancellation),Json);
        if(manifest is null||manifest.Id==Guid.Empty||manifest.Clock!="host-command"||
            manifest.SampleSynchronizationVerified||manifest.Captures is not {Length:2})
            throw new InvalidDataException("Manifesto do par I/Q incompatível.");
        var hack=manifest.Captures[0];
        var pluto=manifest.Captures[1];
        if(hack is null||pluto is null||hack.Name!="HackRF"||pluto.Name!="Pluto"||
            hack.Rate is not (8_000_000 or 10_000_000 or 16_000_000 or 20_000_000)||
            pluto.Rate is <2_000_000 or >5_000_000||hack.Frequency is <70_000_000 or >6_000_000_000||
            pluto.Frequency<hack.Frequency-1000||pluto.Frequency>hack.Frequency+1000)
            throw new InvalidDataException("As fontes, taxas ou frequências do par I/Q são incompatíveis.");
        var clips=new List<object>(2);
        foreach(var clip in manifest.Captures)
        {
            var stem=clip.Name.ToLowerInvariant();
            if(clip.DataFile!=stem+".sigmf-data"||clip.MetadataFile!=stem+".sigmf-meta"||
                (long)clip.Pairs*1000<(long)clip.Rate*24||(long)clip.Pairs*1000>(long)clip.Rate*400||
                clip.Sha256 is not {Length:64})
                throw new InvalidDataException("Tamanho ou nome dos arquivos SigMF incompatível com o manifesto.");
            var samples=await Member(zip,clip.DataFile,clip.Pairs*2,cancellation);
            if(samples.Length!=clip.Pairs*2||!Convert.ToHexString(SHA256.HashData(samples))
                .Equals(clip.Sha256,StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("Tamanho ou SHA-256 divergente no I/Q de "+clip.Name+".");
            using var meta=JsonDocument.Parse(await Member(zip,clip.MetadataFile,8192,cancellation));
            var global=meta.RootElement.GetProperty("global");
            var captures=meta.RootElement.GetProperty("captures");
            if(global.GetProperty("core:datatype").GetString()!="ci8"||
                global.GetProperty("core:sample_rate").GetInt32()!=clip.Rate||captures.GetArrayLength()!=1||
                captures[0].GetProperty("core:sample_start").GetInt64()!=0||
                captures[0].GetProperty("core:frequency").GetInt64()!=clip.Frequency||
                captures[0].TryGetProperty("core:datetime",out _))
                throw new InvalidDataException("Metadados SigMF divergentes em "+clip.Name+".");
            clips.Add(new {clip.Name,clip.Serial,clip.Rate,clip.Frequency,clip.Pairs,clip.Sha256,Iq=samples});
        }
        return new {manifest.Id,manifest.Clock,manifest.SampleSynchronizationVerified,clips};
    }

    static async Task<byte[]> Member(ZipArchive zip,string name,int maximum,CancellationToken cancellation)
    {
        var members=zip.Entries.Where(entry=>entry.FullName==name).ToArray();
        if(members.Length!=1||members[0].Length<1||members[0].Length>maximum)
            throw new InvalidDataException("Entrada ausente, repetida ou acima do limite: "+name+".");
        var result=new byte[(int)members[0].Length];
        await using var stream=members[0].Open();
        await stream.ReadExactlyAsync(result,cancellation);
        if(stream.ReadByte()!=-1)throw new InvalidDataException("Entrada ZIP acima do tamanho declarado.");
        return result;
    }
}
