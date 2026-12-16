using System.Buffers.Binary;
using System.Globalization;
using System.Security.Cryptography;
using System.Text.Json;

sealed record SatDumpImage(int Index, string Name, string? RelativePath=null, string? Sha256=null, string? Status=null);
sealed record SatelliteOrigin(string? Source,DateTimeOffset? Utc,long? Frequency,int Rate,string? ArchiveId,long? FirstSample,
    long Samples,string Format="cs8",
    [property:System.Text.Json.Serialization.JsonIgnore(Condition=System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingDefault)]
    int OffsetHz=0);
sealed record SatelliteTiming(string State,int? MoscowYear=null,DateTimeOffset? InstrumentUtc=null);
sealed record SatelliteCadu(string Name,int Frames,string Sha256);
sealed record SatelliteSoft(string Name,int SymbolRate,long Symbols,string Sha256);
sealed record SatDumpResult(Guid Id, SatDumpImage[] Files, string Log,string? Pipeline=null,SatelliteOrigin? Origin=null,
    SatelliteTiming? Timing=null,SatelliteCadu? Cadu=null,FciMetadata? Fci=null,SatelliteSoft? Soft=null);

sealed class SatDumpDecoder(RadioTools tools, string products)
{
    static readonly JsonSerializerOptions json=new(JsonSerializerDefaults.Web);
    public const int CaduFrameSize=1024;
    public const int MaximumCaduBytes=16*1024*1024;
    public const int MinimumSoftBytes=16384;
    public const int MaximumSoftBytes=72_000_000;

    public static bool SupportsPipeline(string? pipeline) =>
        pipeline is "noaa_apt" or "noaa_hrpt" or "meteor_m2_lrpt" or "meteor_m2-x_lrpt" or "meteor_m2-x_lrpt_80k" or "meteor_hrpt" or "metop_ahrpt";

    public static bool ValidCapture(string? pipeline,int rate, long? bytes, long max,int bytesPerPair=2) =>
        rate >= (pipeline switch {"metop_ahrpt"=>4_666_666,"meteor_hrpt" or "noaa_hrpt"=>1_330_800,_=>24_000}) && rate <= 20_000_000 &&
        bytes >= bytesPerPair && bytes <= max && bytes % bytesPerPair == 0;

    public Task<SatDumpResult> Decode(string pipeline,Stream input,int rate,Guid id,CancellationToken cancellation,SatelliteOrigin origin) =>
        DecodeInput(pipeline,input,rate,id,cancellation,origin,null);

    public Task<SatDumpResult> DecodeCadu(string pipeline,Stream input,string name,CancellationToken cancellation) =>
        DecodeInput(pipeline,input,0,Guid.NewGuid(),cancellation,null,name);

    public Task<SatDumpResult> DecodeSoft(string pipeline,Stream input,string name,CancellationToken cancellation) =>
        DecodeInput(pipeline,input,pipeline=="meteor_m2-x_lrpt_80k"?80_000:72_000,Guid.NewGuid(),cancellation,null,name,soft:true);

    public async Task<SatDumpResult> ImportFci(Stream input,long length,string name,string channel,CancellationToken cancellation)
    {
        var id=Guid.NewGuid();
        var folder=Path.Combine(products,id.ToString("N"));
        var pending=Directory.CreateDirectory(folder+".pending").FullName;
        var file=Path.Combine(pending,"entrada.nc");
        try
        {
            await using(var target=File.Create(file))
            {
                await input.CopyToAsync(target,cancellation);
                if(target.Length!=length)throw new InvalidDataException("O segmento FCI chegou incompleto.");
            }
            var (metadata,preview)=FciNetcdf.ConvertChunk(file,pending,name,channel,cancellation);
            File.Delete(file);
            string hash;
            using(var image=File.OpenRead(Path.Combine(pending,preview)))hash=Convert.ToHexString(SHA256.HashData(image));
            var result=new SatDumpResult(id,[new(0,preview,preview,hash,"verified")],
                "Segmento NetCDF-4 FCI importado em ordem nativa.", "mtg_fci",Fci:metadata);
            await File.WriteAllTextAsync(Path.Combine(pending,"resultado.json"),JsonSerializer.Serialize(result,json),cancellation);
            cancellation.ThrowIfCancellationRequested();
            Directory.Move(pending,folder);
            return result;
        }
        finally{if(Directory.Exists(pending))Directory.Delete(pending,true);}
    }

    static async Task ValidateFloatIq(string file,long samples,CancellationToken cancellation)
    {
        await using var stream=File.OpenRead(file);
        if(stream.Length!=samples*8)
            throw new InvalidDataException("O recorte CF32 chegou incompleto.");
        var buffer=new byte[64*1024];
        for(long remaining=stream.Length;remaining>0;)
        {
            var length=(int)Math.Min(remaining,buffer.Length);
            await stream.ReadExactlyAsync(buffer.AsMemory(0,length),cancellation);
            for(var offset=0;offset<length;offset+=sizeof(float))
                if(!float.IsFinite(BinaryPrimitives.ReadSingleLittleEndian(buffer.AsSpan(offset,sizeof(float)))))
                    throw new InvalidDataException("O recorte CF32 contém amostras NaN ou infinitas.");
            remaining-=length;
        }
    }

    public Stream? FciCounts(Guid id)
    {
        if(ReadSaved(id)?.Fci is not {} metadata)return null;
        var name=Path.Combine(products,id.ToString("N"),"contagens.u16le");
        FileStream? stream=null;
        try
        {
            if((File.GetAttributes(name)&FileAttributes.ReparsePoint)!=0)return null;
            stream=File.OpenRead(name);
            if(stream.Length==2L*metadata.Width*metadata.Height&&
                Convert.ToHexString(SHA256.HashData(stream))==metadata.CountsSha256)
            {
                stream.Position=0;
                var verified=stream;stream=null;return verified;
            }
        }
        catch(IOException){}
        catch(UnauthorizedAccessException){}
        finally{stream?.Dispose();}
        return null;
    }

    async Task<SatDumpResult> DecodeInput(string pipeline,Stream input,int rate,Guid id,CancellationToken cancellation,
        SatelliteOrigin? origin,string? inputName,bool soft=false)
    {
        var folder=Path.Combine(products,id.ToString("N"));
        const string manifest="resultado.json";
        var saved=Path.Combine(folder,manifest);
        if(File.Exists(saved))
        {
            try
            {
                var previous=JsonSerializer.Deserialize<SatDumpResult>(await File.ReadAllTextAsync(saved,cancellation),json);
                if(previous?.Id==id&&previous.Files!=null)return WithImageStatus(folder,previous);
            }
            catch(JsonException) { }
            throw new IOException("O registro de produtos do SatDump está inválido.");
        }

        var pending=folder+".pending";
        var format=origin?.Format switch {"cs16"=>"cs16","cf32"=>"f32",_=>"cs8"};
        var file=Path.Combine(Path.GetTempPath(),$"rf95-{id:N}."+(soft?"s":inputName is null?format:"cadu"));
        try
        {
            if(Directory.Exists(pending))Directory.Delete(pending,true);
            Directory.CreateDirectory(pending);
            await using(var target=File.Create(file))
                await input.CopyToAsync(target,cancellation);
            SatelliteCadu? cadu=null;
            SatelliteSoft? symbols=null;
            var moscowYear=pipeline=="meteor_hrpt"&&origin is not null?MeteorYear(origin):null;
            List<string> arguments;
            if(soft)
            {
                symbols=await ReadSoft(file,inputName!,rate,cancellation);
                arguments=[pipeline,"soft",file,pending];
            }
            else if(inputName is not null)
            {
                cadu=await ReadCadu(file,inputName,cancellation);
                arguments=[pipeline,"cadu",file,pending];
            }
            else
            {
                if(origin?.Format=="cf32")await ValidateFloatIq(file,origin.Samples,cancellation);
                arguments=[pipeline,"baseband",file,pending,"--samplerate",
                    rate.ToString(CultureInfo.InvariantCulture),"--baseband_format",format];
                if(origin?.OffsetHz is int shift&&shift!=0)
                {
                    // The report stores the channel offset; the mixer applies the opposite shift.
                    arguments.AddRange(["--freq_shift",(-shift).ToString(CultureInfo.InvariantCulture)]);
                }
                // The HRPT PM demodulator tracks the residual carrier.
                if(pipeline is not ("meteor_hrpt" or "noaa_hrpt"))arguments.Add("--dc_block");
                if(pipeline is "metop_ahrpt" or "noaa_hrpt")arguments.AddRange(["--ignore_integrated_tle","true"]);
                if(moscowYear is int year)arguments.AddRange(["--year_override",year.ToString(CultureInfo.InvariantCulture)]);
            }
            var result=await tools.Run("satdump",arguments.ToArray(),TimeSpan.FromSeconds(130),cancellation);
            if(soft)
            {
                var recovered=new FileInfo(Path.Combine(pending,pipeline+".cadu"));
                if(recovered.Exists&&recovered.Length>0)cadu=await ReadCadu(recovered.FullName,recovered.Name,cancellation);
            }
            var diagnostic=pipeline=="noaa_hrpt"
                ? NoaaHrptAvhrr.WriteImages(pending,cancellation)+Environment.NewLine+result.Diagnostics
                : result.Diagnostics;
            var files=FindImages(pending,pipeline).Select((path,index)=>
            {
                using var image=File.OpenRead(path);
                return new SatDumpImage(index,Path.GetFileName(path),Path.GetRelativePath(pending,path),
                    Convert.ToHexString(SHA256.HashData(image)));
            }).ToArray();
            var timing=pipeline=="meteor_hrpt"&&origin is not null?MeteorTiming(pending,origin,moscowYear):null;
            var finished=new SatDumpResult(id,files,diagnostic,pipeline,origin,timing,cadu,Soft:symbols);
            await File.WriteAllTextAsync(Path.Combine(pending,manifest),JsonSerializer.Serialize(finished,json),cancellation);
            cancellation.ThrowIfCancellationRequested();
            Directory.Move(pending,folder);
            return finished with {Files=files.Select(image=>image with {Status="verified"}).ToArray()};
        }
        finally
        {
            File.Delete(file);
            if(Directory.Exists(pending))Directory.Delete(pending,true);
        }
    }

    static async Task<SatelliteSoft> ReadSoft(string path,string name,int rate,CancellationToken cancellation)
    {
        await using var input=File.OpenRead(path);
        if(input.Length is < MinimumSoftBytes or > MaximumSoftBytes||input.Length%2!=0)
            throw new InvalidDataException("Use pares de decisões suaves LRPT de 8 bits, entre 16 KiB e 72 MB.");
        var header=new byte[12];
        await input.ReadExactlyAsync(header,cancellation);
        if(header.AsSpan(0,4).SequenceEqual("RIFF"u8)||header.AsSpan(0,4).SequenceEqual("RF64"u8)||
            header.AsSpan(0,4).SequenceEqual("fLaC"u8)||header.AsSpan(0,4).SequenceEqual(new byte[]{0x1a,0xcf,0xfc,0x1d}))
            throw new InvalidDataException("O arquivo contém WAV, FLAC ou CADU. Abra-o na entrada correspondente.");
        input.Position=0;
        var hash=Convert.ToHexString(await SHA256.HashDataAsync(input,cancellation));
        return new(name,rate,input.Length/2,hash);
    }

    static async Task<SatelliteCadu> ReadCadu(string path,string name,CancellationToken cancellation)
    {
        await using var input=File.OpenRead(path);
        if(input.Length is < CaduFrameSize or > MaximumCaduBytes||input.Length%CaduFrameSize!=0)
            throw new InvalidDataException("Use um arquivo de quadros CADU inteiros de 1.024 bytes.");
        var frame=new byte[CaduFrameSize];
        var count=(int)(input.Length/CaduFrameSize);
        using var hash=IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        for(var index=0;index<count;index++)
        {
            await input.ReadExactlyAsync(frame,cancellation);
            if(frame[0]!=0x1a||frame[1]!=0xcf||frame[2]!=0xfc||frame[3]!=0x1d)
                throw new InvalidDataException($"Marcador CADU inválido no quadro {index+1}.");
            hash.AppendData(frame);
        }
        return new(name,count,Convert.ToHexString(hash.GetHashAndReset()));
    }

    static int? MeteorYear(SatelliteOrigin origin)
    {
        if(origin.Utc is not {} start)return null;
        try
        {
            // Meteor BIS-M gives the day in Moscow time without a year.
            var local=start.ToOffset(TimeSpan.FromHours(3));
            return local.AddSeconds((double)origin.Samples/origin.Rate).Year==local.Year?local.Year:null;
        }
        catch(ArgumentException){return null;}
    }

    static SatelliteTiming MeteorTiming(string folder,SatelliteOrigin origin,int? moscowYear)
    {
        if(origin.Utc is not {} start)return new("source-time-unknown");
        if(moscowYear is null)return new("year-unverified");
        var metadata=new FileInfo(Path.Combine(folder,"dataset.json"));
        if(!metadata.Exists||metadata.Length>64*1024)return new("instrument-time-unavailable",moscowYear);
        try
        {
            using var dataset=JsonDocument.Parse(File.ReadAllBytes(metadata.FullName));
            if(dataset.RootElement.ValueKind==JsonValueKind.Object&&
               dataset.RootElement.TryGetProperty("timestamp",out var timestamp)&&timestamp.ValueKind==JsonValueKind.Number&&
               timestamp.TryGetDouble(out var seconds)&&double.IsFinite(seconds)&&seconds>=0&&seconds<=253402300799)
            {
                var utc=DateTimeOffset.UnixEpoch.AddSeconds(seconds);
                if(utc>=start&&utc<start.AddSeconds((double)origin.Samples/origin.Rate))
                    return new("within-capture",moscowYear,utc);
                return new("outside-capture",moscowYear);
            }
        }
        catch(JsonException) { }
        catch(IOException) { }
        return new("instrument-time-unavailable",moscowYear);
    }

    public Stream? Product(Guid job, int index)
    {
        var folder=Path.Combine(products,job.ToString("N"));
        if(index is < 0 or >= 48)return null;
        var saved=ReadSaved(job);
        var item=saved?.Files.FirstOrDefault(image=>image.Index==index);
        if(item is null || !Directory.Exists(folder))return null;
        return OpenImage(folder,FindImages(folder,saved!.Pipeline),item,out _);
    }

    public SatDumpResult? ReadSaved(Guid id,bool verifyImages=false)
    {
        var manifest=Path.Combine(products,id.ToString("N"),"resultado.json");
        if(!File.Exists(manifest))return null;
        try
        {
            var item=JsonSerializer.Deserialize<SatDumpResult>(File.ReadAllText(manifest),json);
            if(item?.Id!=id || item.Files is not {Length:>0})return null;
            return verifyImages?WithImageStatus(Path.GetDirectoryName(manifest)!,item):item;
        }
        catch(JsonException){return null;}
        catch(IOException){return null;}
    }

    static SatDumpResult WithImageStatus(string folder,SatDumpResult item)
    {
        var paths=FindImages(folder,item.Pipeline);
        return item with {Files=item.Files.Select(image=>
        {
            using var stream=OpenImage(folder,paths,image,out var status);
            return image with {Status=status};
        }).ToArray()};
    }

    static FileStream? OpenImage(string folder,string[] paths,SatDumpImage image,out string status)
    {
        status="missing";
        // Older manifests only stored names. Duplicates cannot be safely restored.
        var matches=paths.Where(path=>image.RelativePath is null
            ? Path.GetFileName(path)==image.Name
            : Path.GetRelativePath(folder,path)==image.RelativePath).Take(2).ToArray();
        if(matches.Length!=1)return null;
        FileStream? stream=null;
        try
        {
            stream=File.OpenRead(matches[0]);
            if(image.Sha256 is null)
            {
                status="legacy";
                return stream;
            }
            if(Convert.ToHexString(SHA256.HashData(stream))==image.Sha256)
            {
                stream.Position=0;
                status="verified";
                return stream;
            }
            status="corrupt";
        }
        catch(IOException) { }
        catch(UnauthorizedAccessException) { }
        stream?.Dispose();
        return null;
    }

    public IEnumerable<object> Gallery()
    {
        if(!Directory.Exists(products))yield break;
        foreach(var folder in new DirectoryInfo(products).EnumerateDirectories()
            .Where(d=>Guid.TryParseExact(d.Name,"N",out _)).OrderByDescending(d=>d.LastWriteTimeUtc))
        {
            if(ReadSaved(Guid.Parse(folder.Name)) is {} item)
                yield return new {item.Id,item.Pipeline,item.Origin,item.Cadu,item.Soft,
                    fci=item.Fci is {} fci?new {fci.Source,fci.Channel,fci.StartUtc}:null,count=item.Files.Length};
        }
    }

    static string[] FindImages(string folder,string? pipeline)
    {
        var avhrr = pipeline=="noaa_hrpt";
        var directory = avhrr ? Path.Combine(folder,"rf95-avhrr") : folder;
        if(!Directory.Exists(directory))return [];
        if(avhrr&&(File.GetAttributes(directory)&FileAttributes.ReparsePoint)!=0)return [];
        return Directory.EnumerateFiles(directory,"*.png",
            new EnumerationOptions { RecurseSubdirectories=!avhrr, MaxRecursionDepth=5, AttributesToSkip=FileAttributes.ReparsePoint })
            .OrderBy(file=>file,StringComparer.OrdinalIgnoreCase).Take(48).ToArray();
    }
}
