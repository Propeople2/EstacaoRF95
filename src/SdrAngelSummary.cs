using System.Text.Json;

static class SdrAngelSummary
{
    private static readonly HttpClient Client = new(new SocketsHttpHandler
    {
        UseProxy = false,
        AllowAutoRedirect = false,
        UseCookies = false,
        PooledConnectionLifetime = TimeSpan.FromSeconds(30)
    });
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private const int Limit = 512_000;
    public static async Task<object> ReadAmAsync(int port,int set,int channel,int? amplitude,CancellationToken cancellation)
    {
        using var deadline=CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        deadline.CancelAfter(TimeSpan.FromSeconds(5));
        string prefix=$"http://127.0.0.1:{port}/sdrangel/deviceset/{set}";
        async Task<JsonElement> Exchange(string path,object? patch=null)
        {
            using var req=new HttpRequestMessage(patch is null?HttpMethod.Get:HttpMethod.Patch,prefix+path);
            if(patch is not null)req.Content=new StringContent(JsonSerializer.Serialize(patch),System.Text.Encoding.UTF8,"application/json");
            using var response=await Client.SendAsync(req,HttpCompletionOption.ResponseHeadersRead,deadline.Token);
            if(!response.IsSuccessStatusCode)throw new InvalidOperationException($"SDRangel retornou HTTP {(int)response.StatusCode}.");
            await using var stream=await response.Content.ReadAsStreamAsync(deadline.Token);
            var bytes=new byte[Limit+1];
            int count=await stream.ReadAtLeastAsync(bytes,bytes.Length,false,deadline.Token);
            if(count>Limit)throw new InvalidOperationException("Resposta externa acima do limite.");
            using var doc=JsonDocument.Parse(bytes.AsMemory(0,count));
            return doc.RootElement.Clone();
        }
        static int Amplitude(JsonElement device)
        {
            if(!device.TryGetProperty("deviceHwType",out var type)||type.GetString()!="TestSource"||
                !device.TryGetProperty("direction",out var dir)||dir.GetInt32()!=0||
                !device.TryGetProperty("testSourceSettings",out var settings)||
                !settings.TryGetProperty("useReverseAPI",out var reverse)||reverse.GetInt32()!=0||
                !settings.TryGetProperty("amplitudeBits",out var bits)||!bits.TryGetInt32(out var value))
                throw new InvalidOperationException("Selecione um TestSource RX local com a API reversa desligada.");
            return value;
        }
        string reportPath=$"/channel/{channel}/report";
        async Task<JsonElement> ReadReport()
        {
            var report=await Exchange(reportPath);
            if(!report.TryGetProperty("direction",out var dir)||dir.GetInt32()!=0||
                !report.TryGetProperty("channelType",out var type)||type.GetString()!="AMDemod"||
                !report.TryGetProperty("AMDemodReport",out var am)||!am.TryGetProperty("channelPowerDB",out var power)||
                !power.TryGetDouble(out double db)||!double.IsFinite(db))
                throw new InvalidOperationException("Inicie o receptor TestSource com um canal AMDemod no SDRangel.");
            return am;
        }
        var old=Amplitude(await Exchange("/device/settings"));
        var report=await ReadReport();
        int actual=old;
        if(amplitude is int value && value!=old)
        {
            await Exchange("/device/settings",new {direction=0,deviceHwType="TestSource",testSourceSettings=new {amplitudeBits=value}});
            await Task.Delay(700,deadline.Token);
            actual=Amplitude(await Exchange("/device/settings"));
            if(actual!=value)throw new InvalidOperationException("O SDRangel não confirmou a amplitude solicitada.");
            report=await ReadReport();
        }
        return new {port,set,channel,device="TestSource",decoder="AMDemod",previousAmplitude=old,amplitude=actual,
            powerDb=report.GetProperty("channelPowerDB").GetDouble(),report,utc=DateTimeOffset.UtcNow};
    }

    public static async Task<Snapshot> LoadAsync(int port,CancellationToken cancellation)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        deadline.CancelAfter(TimeSpan.FromSeconds(3));
        try
        {
            using var response = await Client.GetAsync($"http://127.0.0.1:{port}/sdrangel",
                HttpCompletionOption.ResponseHeadersRead,deadline.Token);
            if(!response.IsSuccessStatusCode)
                throw new InvalidOperationException($"O SDRangel respondeu com HTTP {(int)response.StatusCode}.");
            if(response.Content.Headers.ContentLength > Limit)
                throw new InvalidOperationException("O resumo do SDRangel excedeu 512 kB.");
            await using var stream = await response.Content.ReadAsStreamAsync(deadline.Token);
            var buffer = new byte[Limit+1];
            var count = await stream.ReadAtLeastAsync(buffer,buffer.Length,throwOnEndOfStream:false,
                cancellationToken:deadline.Token);
            if(count>Limit)throw new InvalidOperationException("O resumo do SDRangel excedeu 512 kB.");
            var raw=JsonSerializer.Deserialize<Summary>(buffer.AsSpan(0,count),Json);
            if(raw?.Devicesetlist is null||string.IsNullOrWhiteSpace(raw.Version)||string.IsNullOrWhiteSpace(raw.Appname))
                throw new InvalidOperationException("A porta local não retornou um resumo SDRangel reconhecido.");
            var receivers=(raw.Devicesetlist.DeviceSets??[]).OfType<DeviceSet>()
                .Where(set=>set.SamplingDevice?.Direction==0)
                .Select(set =>
                {
                    var device=set.SamplingDevice!;
                    var channels=(set.Channels??[]).OfType<Channel>()
                        .Where(channel=>channel.Direction is null or 0)
                        .Select(channel=>new RxChannel(channel.Index,channel.Id,channel.Title,channel.DeltaFrequency))
                        .ToArray();
                    return new Receiver(device.Index,device.HwType,device.State,device.CenterFrequency,
                        device.Bandwidth,channels);
                }).ToArray();
            return new Snapshot(raw.Appname,raw.Version,port,DateTimeOffset.UtcNow,receivers);
        }
        catch(HttpRequestException error)
        {
            throw new InvalidOperationException($"Não foi possível consultar o SDRangel em 127.0.0.1:{port}.",error);
        }
        catch(JsonException error)
        {
            throw new InvalidOperationException("A porta local não retornou JSON válido do SDRangel.",error);
        }
        catch(OperationCanceledException) when(!cancellation.IsCancellationRequested)
        {
            throw new TimeoutException("O SDRangel não respondeu em até 3 segundos.");
        }
    }

    public sealed record Snapshot(string App,string Version,int Port,DateTimeOffset Utc,Receiver[] Receivers);
    public sealed record Receiver(int Index,string? Hardware,string? State,long? CenterHz,int? Bandwidth,RxChannel[] Channels);
    public sealed record RxChannel(int Index,string? Id,string? Title,int? OffsetHz);
    private sealed record Summary(string? Version,string? Appname,DeviceSetList? Devicesetlist);
    private sealed record DeviceSetList(DeviceSet?[]? DeviceSets);
    private sealed record DeviceSet(SamplingDevice? SamplingDevice,Channel?[]? Channels);
    private sealed record SamplingDevice(int Index,int? Direction,string? HwType,string? State,long? CenterFrequency,int? Bandwidth);
    private sealed record Channel(int Index,int? Direction,string? Id,string? Title,int? DeltaFrequency);
}
