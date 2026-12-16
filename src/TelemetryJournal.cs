using System.Text.Json;

sealed record TelemetryRequest(Guid Id,string? Source,JsonElement[]? Rows);
sealed record TelemetryBatch(Guid Id,DateTimeOffset RecordedUtc,string Source,Dictionary<string,JsonElement>[] Rows);

sealed class TelemetryJournal(string directory)
{
    readonly SemaphoreSlim gate=new(1,1);
    Dictionary<SensorIdentity,SortedSet<DateTimeOffset>>? presenceIndex;
    static readonly JsonSerializerOptions json=new(JsonSerializerDefaults.Web);
    static readonly string[] fields=
    [
        "model","id","channel","time","type","temperature_C","temperature_F","humidity","pressure_hPa","pressure_psi",
        "wind_avg_km_h","wind_avg_m_s","wind_avg_mi_h","wind_max_m_s","wind_max_km_h","wind_max_mi_h",
        "wind_dir_deg","rain_mm","rain_in","battery_ok",
        "protocol","mod","freq","freq1","freq2","rssi","snr","noise"
    ];

    public async Task<TelemetryBatch> Append(TelemetryRequest request,CancellationToken cancellation)
    {
        var rows=new List<Dictionary<string,JsonElement>>();
        foreach(var row in request.Rows!)
        {
            if(row.ValueKind!=JsonValueKind.Object||!row.TryGetProperty("model",out var model)||
                model.ValueKind!=JsonValueKind.String||string.IsNullOrWhiteSpace(model.GetString())||
                model.GetString()!.Length>128)continue;
            var values=new Dictionary<string,JsonElement>();
            foreach(var name in fields)
            {
                if(!row.TryGetProperty(name,out var value))continue;
                if(value.ValueKind==JsonValueKind.String&&value.GetString()!.Length<=128 ||
                   value.ValueKind is JsonValueKind.Number or JsonValueKind.True or JsonValueKind.False)
                    values[name]=value;
            }
            rows.Add(values);
        }
        if(rows.Count==0)throw new InvalidOperationException("O lote não contém identidade de sensor válida.");

        await gate.WaitAsync(cancellation);
        try
        {
            Directory.CreateDirectory(directory);
            var file=Path.Combine(directory,request.Id.ToString("N")+".json");
            if(File.Exists(file))
                return await Read(file,cancellation)??throw new IOException("Registro de telemetria inválido.");
            var batch=new TelemetryBatch(request.Id,DateTimeOffset.UtcNow,request.Source!,rows.ToArray());
            var pending=file+".new";
            try
            {
                await File.WriteAllTextAsync(pending,JsonSerializer.Serialize(batch,json),cancellation);
                File.Move(pending,file);
                if(presenceIndex is not null)IndexPresence(presenceIndex,batch);
            }
            finally {if(File.Exists(pending))File.Delete(pending);}
            return batch;
        }
        finally {gate.Release();}
    }

    static void IndexPresence(Dictionary<SensorIdentity,SortedSet<DateTimeOffset>> index,TelemetryBatch batch)
    {
        foreach(var row in batch.Rows)
        {
            if(SensorIdentity.FromRow(row) is not SensorIdentity sensor)continue;
            if(!index.TryGetValue(sensor,out var stamps))index[sensor]=stamps=[];
            stamps.Add(batch.RecordedUtc);
        }
    }

    public async Task<SensorPresenceReading[]> Presence(
        (SensorPresenceRule Rule,SensorIdentity Identity)[] rules,DateTimeOffset now,CancellationToken cancellation)
    {
        await gate.WaitAsync(cancellation);
        try
        {
            if(presenceIndex is null)
            {
                var index=new Dictionary<SensorIdentity,SortedSet<DateTimeOffset>>();
                if(Directory.Exists(directory))
                {
                    foreach(var file in new DirectoryInfo(directory).EnumerateFiles("*.json"))
                    {
                        cancellation.ThrowIfCancellationRequested();
                        if(file.Length>650_000)continue;
                        var batch=await Read(file.FullName,cancellation);
                        if(batch?.Rows is {Length:>0})IndexPresence(index,batch);
                    }
                }
                presenceIndex=index;
            }
            return rules.Select(item=>SensorPresence.Project(item.Rule,presenceIndex.GetValueOrDefault(item.Identity),now)).ToArray();
        }
        finally {gate.Release();}
    }

    public async Task<TelemetryBatch[]> Recent(CancellationToken cancellation)
    {
        if(!Directory.Exists(directory))return [];
        var result=new List<TelemetryBatch>();
        var remaining=2400;
        foreach(var file in new DirectoryInfo(directory).EnumerateFiles("*.json")
            .OrderByDescending(item=>item.LastWriteTimeUtc).ThenBy(item=>item.Name).Take(120))
        {
            if(file.Length>650_000)continue;
            var batch=await Read(file.FullName,cancellation);
            if(batch?.Rows is not {Length:>0})continue;
            var selected=batch.Rows.TakeLast(remaining).ToArray();
            result.Add(batch with {Rows=selected});
            remaining-=selected.Length;
            if(remaining==0)break;
        }
        return result.OrderBy(batch=>batch.RecordedUtc).ToArray();
    }

    static async Task<TelemetryBatch?> Read(string file,CancellationToken cancellation)
    {
        try {return JsonSerializer.Deserialize<TelemetryBatch>(await File.ReadAllTextAsync(file,cancellation),json);}
        catch(Exception error) when(error is IOException or JsonException) {return null;}
    }
}
