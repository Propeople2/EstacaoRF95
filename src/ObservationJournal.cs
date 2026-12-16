using System.Text.Json;

sealed record ObservationInput(Guid Id,double Frequency,double Level,string? Source,string? Antenna,string? Setup,string? Note);
sealed record ObservationEntry(DateTimeOffset Utc,ObservationInput Measurement);

sealed class ObservationJournal(string directory)
{
    static readonly JsonSerializerOptions json=new(JsonSerializerDefaults.Web);

    public async Task<ObservationEntry> Add(ObservationInput input,CancellationToken cancellation)
    {
        Directory.CreateDirectory(directory);
        var path=Path.Combine(directory,input.Id.ToString("N")+".json");
        var pending=Path.Combine(directory,Guid.NewGuid().ToString("N")+".tmp");
        try
        {
            var entry=new ObservationEntry(DateTimeOffset.UtcNow,input);
            await File.WriteAllTextAsync(pending,JsonSerializer.Serialize(entry,json),cancellation);
            try {File.Move(pending,path);}
            catch(IOException) when(File.Exists(path))
            {
                return await Read(path,cancellation)??throw new IOException("Observação existente inválida.");
            }
            return entry;
        }
        finally {if(File.Exists(pending))File.Delete(pending);}
    }

    public async Task<ObservationEntry[]> Recent(CancellationToken cancellation)
    {
        if(!Directory.Exists(directory))return [];
        var result=new List<ObservationEntry>();
        foreach(var file in new DirectoryInfo(directory).EnumerateFiles("*.json")
            .OrderByDescending(item=>item.LastWriteTimeUtc).ThenBy(item=>item.Name).Take(1000))
        {
            if(file.Length>4096)continue;
            var entry=await Read(file.FullName,cancellation);
            if(entry?.Measurement is not null)result.Add(entry);
        }
        return result.OrderByDescending(item=>item.Utc).ToArray();
    }

    static async Task<ObservationEntry?> Read(string path,CancellationToken cancellation)
    {
        try {return JsonSerializer.Deserialize<ObservationEntry>(await File.ReadAllTextAsync(path,cancellation),json);}
        catch(Exception error) when(error is IOException or JsonException) {return null;}
    }
}
