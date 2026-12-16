using System.Text.Json;

sealed record TrackSnapshotRequest(Guid Id,string? Source,JsonElement[]? Tracks);
sealed record TrackSnapshotInfo(Guid Id,string Kind,string Source,DateTimeOffset Utc,int Targets);
sealed record TrackSnapshot(TrackSnapshotInfo Info,JsonElement[] Tracks);

sealed class TrackArchive(string root)
{
    public const int MaxBytes=2_000_000;
    static readonly JsonSerializerOptions json=new(JsonSerializerDefaults.Web);

    public static bool IsKind(string kind)=>kind is "air" or "sea";

    public static bool IsTrack(JsonElement track,string kind)
    {
        var key=kind=="air"?"icao":"mmsi";
        if(track.ValueKind!=JsonValueKind.Object||!track.TryGetProperty(key,out var identity)||
            identity.ValueKind!=JsonValueKind.String||identity.GetString() is not {Length:>=1 and <=16}||
            !track.TryGetProperty("trail",out var trail)||trail.ValueKind!=JsonValueKind.Array||
            trail.GetArrayLength()>120)return false;
        return trail.EnumerateArray().All(point=>
            point.ValueKind==JsonValueKind.Object&&InRange(point,"latitude",90)&&InRange(point,"longitude",180));
    }

    static bool InRange(JsonElement point,string key,double limit)=>
        point.TryGetProperty(key,out var element)&&element.ValueKind==JsonValueKind.Number&&
        element.TryGetDouble(out var value)&&double.IsFinite(value)&&Math.Abs(value)<=limit;

    public async Task<TrackSnapshotInfo> Save(string kind,TrackSnapshotRequest input,CancellationToken cancellation)
    {
        var directory=Path.Combine(root,kind);
        Directory.CreateDirectory(directory);
        var file=Path.Combine(directory,input.Id.ToString("N")+".json");
        var pending=Path.Combine(directory,Guid.NewGuid().ToString("N")+".tmp");
        var info=new TrackSnapshotInfo(input.Id,kind,input.Source!.Trim(),DateTimeOffset.UtcNow,input.Tracks!.Length);
        try
        {
            await File.WriteAllTextAsync(pending,JsonSerializer.Serialize(new TrackSnapshot(info,input.Tracks),json),cancellation);
            try{File.Move(pending,file);}
            catch(IOException) when(File.Exists(file))
            {
                return (await Read(kind,input.Id,cancellation))?.Info??throw new IOException("Sessão existente inválida.");
            }
            return info;
        }
        finally{File.Delete(pending);}
    }

    public async Task<TrackSnapshotInfo[]> Recent(string kind,CancellationToken cancellation)
    {
        var directory=Path.Combine(root,kind);
        if(!Directory.Exists(directory))return [];
        var found=new List<TrackSnapshotInfo>();
        foreach(var file in new DirectoryInfo(directory).EnumerateFiles("*.json")
            .OrderByDescending(entry=>entry.LastWriteTimeUtc).Take(60))
        {
            if(!Guid.TryParseExact(Path.GetFileNameWithoutExtension(file.Name),"N",out var id))continue;
            var entry=await Read(kind,id,cancellation);
            if(entry is not null)found.Add(entry.Info);
        }
        return found.OrderByDescending(info=>info.Utc).ToArray();
    }

    public async Task<TrackSnapshot?> Read(string kind,Guid id,CancellationToken cancellation)
    {
        var file=new FileInfo(Path.Combine(root,kind,id.ToString("N")+".json"));
        if(!file.Exists||file.Length>MaxBytes+4096)return null;
        try
        {
            await using var input=file.OpenRead();
            var entry=await JsonSerializer.DeserializeAsync<TrackSnapshot>(input,json,cancellation);
            return entry?.Info is { } info&&info.Id==id&&info.Kind==kind&&
                entry.Tracks is {Length:>=1 and <=500}&&entry.Tracks.Length==info.Targets&&
                entry.Tracks.All(track=>IsTrack(track,kind))?entry:null;
        }
        catch(Exception error) when(error is IOException or JsonException){return null;}
    }
}
