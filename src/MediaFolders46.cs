using System.Collections.Concurrent;
using System.Text.RegularExpressions;
internal static class MediaFolders46
{
    public static string Desk(string? key)=>key switch{
        "radio"=>"Radio Classica","air"=>"Avioes","sat"=>"Satelites","sea"=>"Maritima","weather"=>"Clima",
        "sensors"=>"Sensores","bench"=>"Bancada","digital"=>"Radioamador","programs"=>"Programas",
        "archive"=>"Player IQ","network"=>"Receptores","science"=>"Observatorio","device"=>"Equipamento",
        "assistant"=>"IA Local","search"=>"Busca de Sinais",_=>"Player IQ"};
    public static string Folder(string root,string name){
        var folder=Directory.CreateDirectory(Path.Combine(root,name));
        if(folder.Attributes.HasFlag(FileAttributes.ReparsePoint))throw new IOException("Pasta redirecionada. Escolha uma pasta local.");
        return folder.FullName;
    }
    static string Player(string name){
        var ext=Path.GetExtension(name).ToLowerInvariant();
        if(ext is ".sigmf" or ".sigmf-meta" or ".sigmf-data")return "SigMF";
        if(ext is ".rfkey" or ".rfpub")return "Chaves";
        if(ext is ".rfiq" or ".rfiqx" or ".cu8")return "Player IQ";
        if(ext is ".rfpsd")return "Espectros";
        if(ext is ".rfchannel")return "Canais";
        if(ext is ".eti")return "DAB";
        if(ext is ".nmea")return "NMEA";
        if(ext is ".groups")return "DSDPlus";
        if(ext is ".rf95avh")return "AVHRR";

        foreach(var mode in new[]{"sstv","navtex","horus","rds","adsb","ais","freeDV","dpmr","p25","dmr","m17","dstar","tetra","ysf","nxdn","drm","nrsc5","mfsk","olivia","ft8","ft4","wspr","aprs","cw","fax","metop","goes","jma","1seg","dab","emwin","feld","rsid","acars","vdl2","rtty","throb","thor","contestia","mt63","dominoex","psk","js8","spi","journaline","ax25","metar","avhrr","apt","lrpt","hrpt","hrit","same","radiossonda","selcal","uat","hfdl","vor","ils","dump1090","dsc","flex","pocsag","sdrtrunk"})
            if(Regex.IsMatch(name,"(^|[^a-z0-9])"+mode+"([^a-z0-9]|$)",RegexOptions.IgnoreCase|RegexOptions.CultureInvariant))
                return mode.ToUpperInvariant();
        return ext switch{
            ".srt" or ".vtt"=>"Legendas",
            ".kml" or ".geojson"=>"Mapas",
            ".cadu" or ".nc" or ".hrit"=>"Satelites",
            ".s16le" or ".f32"=>"Player de audio",
            ".u16le" or ".u16be"=>"Raster",
            ".wav" or ".flac" or ".mp3" or ".aac" or ".ogg" or ".m4a" or ".opus"=>"Player de audio",

            ".c8" or ".cs8" or ".ci8" or ".cf32" or ".iq" or ".raw" or ".cfile" or ".sdriq" or ".rfpair"=>"Player IQ",
            ".ts" or ".trp" or ".m2ts" or ".mp4" or ".webm" or ".avi"=>"Player de video",
            ".png" or ".bmp" or ".jpeg" or ".jpg" or ".pgm" or ".tif" or ".tiff" or ".webp"=>"Imagens",
            ".pcap" or ".pcapng"=>"Pacotes",".adi" or ".adif"=>"Diario de contatos",
            ".ics" or ".tle"=>"Passagens",".grc"=>"GNU Radio",_=>"Dados"};
    }
    internal record Begin(string Name,string Desk);
    record Pending(string Temp,string Dest);
    static readonly ConcurrentDictionary<Guid,Pending> Jobs=new();
    static IEnumerable<FileInfo> RecentFiles(string name, string pattern,int depth){
        var root=new DirectoryInfo(Path.Combine(AppContext.BaseDirectory,name));
        if(!root.Exists||root.Attributes.HasFlag(FileAttributes.ReparsePoint))yield break;
        var opts=new EnumerationOptions{RecurseSubdirectories=true,MaxRecursionDepth=depth,
            IgnoreInaccessible=true,AttributesToSkip=FileAttributes.ReparsePoint|FileAttributes.System|FileAttributes.Hidden};
        foreach(var file in root.EnumerateFiles(pattern,opts)){
            if(file.Exists&&!file.Extension.Equals(".part",StringComparison.OrdinalIgnoreCase))yield return file;
        }
    }
    internal static void Map(WebApplication app){
        app.Lifetime.ApplicationStopped.Register(()=>{
            foreach(var item in Jobs.Values){
                try{File.Delete(item.Temp);}catch(IOException){}catch(UnauthorizedAccessException){}
            }
        });
        app.MapGet("/api/media/recent",()=>Results.Ok(
            RecentFiles("Gravacoes","*",2).Concat(RecentFiles("capturas","*.iq",1))
                .OrderByDescending(f=>f.LastWriteTimeUtc).ThenBy(f=>f.FullName,StringComparer.OrdinalIgnoreCase).Take(100)
                .Select(f=>new{name=f.Name,folder=f.DirectoryName,relative=Path.GetRelativePath(AppContext.BaseDirectory,f.DirectoryName!),time=f.LastWriteTimeUtc}).ToArray()));
        app.MapPost("/api/media/begin",(Begin job)=>{
            if(string.IsNullOrWhiteSpace(job.Name)||job.Name.Length>180)return Results.BadRequest(new{error="Nome de arquivo inválido."});
            var name=Regex.Replace(job.Name,@"[^\p{L}\p{N}_ .()+-]","_").Trim(' ','.');
            if(!Regex.IsMatch(Path.GetExtension(name),@"^\.(wav|flac|mp3|aac|ogg|m4a|opus|sigmf(-data|-meta)?|c8|cs8|ci8|cu8|cf32|cfile|iq|raw|sdriq|rfpair|ts|trp|m2ts|mp4|webm|avi|png|bmp|jpeg|jpg|pgm|tiff?|webp|pcapng|pcap|adi|adif|ics|tle|grc|rf95avh|jsonl?|csv|txt|xml|bin|zip|u16le|u16be|dat|groups|rfpsd|rfiq|rfiqx|rfchannel|rfkey|rfpub|eti|cadu|nc|hrit|s16le|f32|srt|vtt|hex|nmea|kml|geojson)$",RegexOptions.IgnoreCase|RegexOptions.CultureInvariant))
                name+=".dat";
            if(Regex.IsMatch(name,@"^(con|prn|aux|nul|com\d|lpt\d)\.",RegexOptions.IgnoreCase))name="_"+name;
            var dir=Folder(Folder(Folder(AppContext.BaseDirectory,"Gravacoes"),Desk(job.Desk)),Player(name));
            var id=Guid.NewGuid();
            var temp=Path.Combine(dir,id.ToString("N")+".part");
            using(File.Open(temp,FileMode.CreateNew,FileAccess.Write)){}
            Jobs[id]=new(temp,Path.Combine(dir,name));
            return Results.Ok(new{id});
        });
        app.MapPost("/api/media/{id:guid}/{action}",(Guid id,string action)=>{
            if(!Jobs.TryGetValue(id,out var job))return Results.NotFound();
            lock(job){
                if(!Jobs.ContainsKey(id))return Results.NotFound();
                if(action=="abort"){File.Delete(job.Temp);Jobs.TryRemove(id,out _);return Results.Ok();}
                if(action=="finish"){
                    var path=job.Dest;
                    for(int suffix=2;File.Exists(path);suffix++)
                        path=Path.Combine(Path.GetDirectoryName(job.Dest)!,Path.GetFileNameWithoutExtension(job.Dest)+" ("+suffix+")"+Path.GetExtension(job.Dest));
                    File.Move(job.Temp,path);Jobs.TryRemove(id,out _);
                    return Results.Ok(new{path});
                }
                return Results.BadRequest();
            }
        });
        app.MapPost("/api/media/{id:guid}/write",async(Guid id,long offset,HttpRequest request,CancellationToken ct)=>{
            if(!Jobs.TryGetValue(id,out var job))return Results.NotFound();
            if(request.ContentLength is null or >8388608)return Results.BadRequest();
            using var bytes=new MemoryStream();
            await request.Body.CopyToAsync(bytes,ct);
            lock(job){
                if(!Jobs.ContainsKey(id))return Results.NotFound();
                using var output=File.Open(job.Temp,FileMode.Open,FileAccess.Write,FileShare.None);
                if(offset<0||offset>output.Length)return Results.BadRequest();
                output.Position=offset;bytes.WriteTo(output);
            }
            return Results.Ok();
        });
    }
}
