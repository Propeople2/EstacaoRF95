using System.Text.Json;
using System.Text.Json.Serialization;

static class OpenWebRx
{
    static readonly HttpClient Client=new(new SocketsHttpHandler{UseProxy=false,AllowAutoRedirect=false,UseCookies=false});
    static readonly JsonSerializerOptions Json=new(JsonSerializerDefaults.Web);
    sealed record Receiver(string? Name);
    sealed record Profile(string? Name,[property:JsonPropertyName("center_freq")] long? Hz,[property:JsonPropertyName("sample_rate")] int Rate);
    sealed record Device(string? Name,Profile[]? Profiles);
    sealed record Status(Receiver? Receiver,string? Version,Device[]? Sdrs);

    public static async Task<object> Read(int port,CancellationToken cancellation)
    {
        if(port is <1 or >65535)throw new InvalidDataException("Porta OpenWebRX inválida.");
        using var deadline=CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        deadline.CancelAfter(TimeSpan.FromSeconds(3));
        using var response=await Client.GetAsync($"http://127.0.0.1:{port}/status.json",HttpCompletionOption.ResponseHeadersRead,deadline.Token);
        response.EnsureSuccessStatusCode();
        const int max=256*1024;
        using var body=await response.Content.ReadAsStreamAsync(deadline.Token);
        var data=new byte[max+1];
        var length=await body.ReadAtLeastAsync(data,data.Length,false,deadline.Token);
        if(length>max)throw new InvalidDataException("Inventário OpenWebRX acima de 256 KiB.");
        var status=JsonSerializer.Deserialize<Status>(data.AsSpan(0,length),Json);
        if(string.IsNullOrWhiteSpace(status?.Receiver?.Name)||status.Sdrs is null||status.Sdrs.Length>64)
            throw new InvalidDataException("Resposta incompatível com o inventário OpenWebRX.");
        var profiles=new List<object>();
        foreach(var device in status.Sdrs)
        {
            if(device?.Profiles==null||device.Profiles.Length>256)throw new InvalidDataException("Lista de perfis OpenWebRX incompatível.");
            foreach(var p in device.Profiles)
            {
                if(string.IsNullOrWhiteSpace(p?.Name)||p.Hz is null or <0 or >4503599627370495L||p.Rate<=0)throw new InvalidDataException("Perfil OpenWebRX incompleto.");
                profiles.Add(new {device=device.Name,name=p.Name,frequencyHz=p.Hz,sampleRate=p.Rate});
            }
        }
        return new {name=status.Receiver.Name,status.Version,profiles,port,observedUtc=DateTimeOffset.UtcNow};
    }
}
