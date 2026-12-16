using System.Diagnostics;
using System.Buffers.Binary;
using System.Globalization;
using System.IO.Compression;
using System.IO.Pipes;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http.Features;

var builder = WebApplication.CreateSlimBuilder(new WebApplicationOptions
{
    ContentRootPath = AppContext.BaseDirectory,
    Args = args
});
builder.WebHost.ConfigureKestrel(options =>
{
    options.Listen(IPAddress.Loopback, 0);
    options.Limits.MaxRequestBodySize = 20 * 1024 * 1024;
});
builder.Logging.ClearProviders();
var app = builder.Build();
#if RF95_PUBLIC
using N100Receiver? n100=null;
#else
using var n100=Environment.GetEnvironmentVariable("RF95_N100_RX")=="1"?new N100Receiver():null;
#endif
if(n100 is not null){
    try{await n100.Ready();}
    catch(Exception e){Console.Error.WriteLine("HackRF no N100: "+e.Message+" · Use Reconectar N100 em Equipamento.");}
}
var tools = new RadioTools(n100);
var exchange=new StationExchange();
var plutoPort=30431;
if(Environment.GetEnvironmentVariable("RF95_PLUTO_LOCAL_PORT") is { } configuredPlutoPort&&
    (!int.TryParse(configuredPlutoPort,NumberStyles.None,CultureInfo.InvariantCulture,out plutoPort)||plutoPort is <1024 or >65535))
    throw new ArgumentException("RF95_PLUTO_LOCAL_PORT precisa ser uma porta de 1024 a 65535.");
var plutoUri=plutoPort==30431?"ip:127.0.0.1":$"ip:127.0.0.1:{plutoPort}";
var tetraReferenceVoice = new TetraReferenceVoice(Path.Combine(AppContext.BaseDirectory,"tools","tetra","sdecoder.exe"));
var tvWindowsPreview = new TvWindowsPreview(Path.Combine(AppContext.BaseDirectory,"tools","tv","tv-preview.exe"));
var token = Convert.ToHexString(System.Security.Cryptography.RandomNumberGenerator.GetBytes(24));
var archive = Path.Combine(AppContext.BaseDirectory, "capturas");
var scheduledArchive=new ScheduledArchiveRecovery(archive);
var archivePolicyPath = Path.Combine(AppContext.BaseDirectory, "limite-arquivo.json");
using var archiveWrites = new SemaphoreSlim(1, 1);
var settings = Path.Combine(AppContext.BaseDirectory, "ajustes.json");
var receiverBridges=new ReceiverBridges(Path.Combine(AppContext.BaseDirectory,"pontes-rx.json"));
var regionalPlanPath = Path.Combine(AppContext.BaseDirectory, "plano-regional.json");
var products = Path.Combine(AppContext.BaseDirectory, "produtos");
var discovery = Path.Combine(AppContext.BaseDirectory, "linhas-de-base");
var archiveJson = new JsonSerializerOptions(JsonSerializerDefaults.Web);
var decoders = new RadioDecoders(tools);
var aviationDecoder = new AviationFileDecoder(tools);
var telemetry = new TelemetryJournal(Path.Combine(AppContext.BaseDirectory,"telemetria"));
var observations = new ObservationJournal(Path.Combine(AppContext.BaseDirectory,"observacoes"));
var tracks = new TrackArchive(Path.Combine(AppContext.BaseDirectory,"trajetorias"));
var segmentRecording = new SegmentRecording(app.Lifetime.ApplicationStopping);
var rotorPass=new RotorPass(app.Lifetime.ApplicationStopping);
var satDump = new SatDumpDecoder(tools,products);
using var satelliteJob = new SemaphoreSlim(1, 1);
using var weakSignalJob = new SemaphoreSlim(1, 1);
using var m17VoiceJob = new SemaphoreSlim(1, 1);
using var aviationFileJob = new SemaphoreSlim(1, 1);
const int archiveBytes = 72_000_000;
const int minimumArchiveRate = 8_000;
var release=typeof(DecodeQueue).Assembly.GetCustomAttributes<AssemblyMetadataAttribute>()
    .FirstOrDefault(item=>item.Key=="RF95Release")?.Value;
var decodeQueue = new DecodeQueue(Path.Combine(AppContext.BaseDirectory, "fila"), release, async (job, cancellation) =>
{
    if(job.Kind=="receive")return await CompleteScheduledRx(job,cancellation);
    var entry = FindArchive(job.CaptureId) ?? throw new InvalidOperationException("A captura da tarefa não está mais disponível.");
    var problem = QueueProblem(job.Kind, job.Pipeline, entry);
    if (problem != null) throw new InvalidOperationException(problem);
    await using var input = File.OpenRead(IqPath46(job.CaptureId));
    if (input.Length != entry.Bytes) throw new InvalidOperationException("O tamanho do I/Q diverge dos metadados do Arquivo.");
    if(job.Kind=="iq-health")
    {
        var measurement = await ArchiveMeasurement.Analyze(input, entry, cancellation);
        return JsonSerializer.SerializeToElement(measurement, archiveJson);
    }
    if(entry.Sha256 is not null)
    {
        var sha=Convert.ToHexString(await SHA256.HashDataAsync(input,cancellation));
        if(!sha.Equals(entry.Sha256,StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("O SHA-256 da captura diverge do Arquivo.");
        input.Position=0;
    }
    if(job.Kind=="satellite")
    {
        await satelliteJob.WaitAsync(cancellation);
        try
        {
            var images=await satDump.Decode(job.Pipeline!,input,entry.Rate,job.Id,cancellation,
                new(entry.Source,entry.Time,entry.Frequency,entry.Rate,entry.Id,entry.FirstSample,entry.Bytes/2));
            return JsonSerializer.SerializeToElement(images,archiveJson);
        }
        finally { satelliteJob.Release(); }
    }
    if(job.Kind is "hfdl" or "vdl2")
    {
        await aviationFileJob.WaitAsync(cancellation);
        try
        {
            var decoded=await aviationDecoder.Decode(job.Kind,entry.Frequency,entry.Frequency,entry.Rate,input,entry.Bytes,cancellation);
            return JsonSerializer.SerializeToElement(new {decoded,origin=new
            {
                captureId=job.CaptureId,frequencyHz=entry.Frequency,rate=entry.Rate,originUtc=entry.Time,
                firstSample=entry.FirstSample,duration=(double)entry.Bytes/(2*entry.Rate),name=entry.Note,
                sha256Verified=entry.Sha256 is not null
            }},archiveJson);
        }
        finally{aviationFileJob.Release();}
    }
    var result = await decoders.Decode(job.Kind, input, entry.Frequency, entry.Rate, cancellation);
    return JsonSerializer.SerializeToElement(result, archiveJson);
});
using var rtlTcpJob = new SemaphoreSlim(1, 1);
var receiveFaults = new Queue<(Guid Session,string Message)>();
var hackRfDiagnostics = new HackRfStreamDiagnostics();
const int columns = 2048;

static string? QueueProblem(string kind, string? pipeline, ArchiveEntry entry) => kind switch
{
    "iq-health" => entry.Bytes is >= 2 and <= archiveBytes && entry.Bytes % 2 == 0 &&
        entry.Rate is >= minimumArchiveRate and <= 20_000_000 ? null : "Escolha uma captura I/Q válida de até 72 MB.",
    "satellite" => SatDumpDecoder.SupportsPipeline(pipeline)&&SatDumpDecoder.ValidCapture(pipeline,entry.Rate,entry.Bytes,archiveBytes)
        ? null : "Selecione um pipeline SatDump disponível e uma captura válida de até 72 MB.",
    "hfdl" or "vdl2" => AviationFileDecoder.Accepts(kind,entry.Frequency,entry.Frequency,entry.Rate,entry.Bytes)
        ? null : "Use uma captura de até 16 MB centrada no canal. Para a fila, selecione uma taxa múltipla de 12 kS/s em HFDL ou 105 kS/s em VDL2.",
    _ => RadioDecoders.Validate(kind,entry.Frequency,entry.Rate,entry.Bytes)
};

app.Use(async (context, next) =>
{
    var response = context.Response;
    response.Headers["X-Content-Type-Options"] = "nosniff";
    response.Headers["Referrer-Policy"] = "no-referrer";
    const string contentPolicy = "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'";
    response.Headers["Content-Security-Policy"] = (context.Request.Path == "/replay-model-worker.js" || context.Request.Path == "/audio-worker146.js")
        ? contentPolicy + "; script-src 'self' 'wasm-unsafe-eval'"
        : contentPolicy;
    if (context.Request.Path.StartsWithSegments("/api"))
    {
        var host = context.Request.Host.Host;
        if (host != "127.0.0.1" || context.Request.Headers["X-RF95-Token"] != token)
        {
            response.StatusCode = StatusCodes.Status403Forbidden;
            return;
        }
        response.Headers.CacheControl = "no-store";
        string? bridge=context.Request.Path.StartsWithSegments("/api/gqrx")?"gqrx":
            context.Request.Path.StartsWithSegments("/api/sdrpp")?"sdrpp":
            context.Request.Path.StartsWithSegments("/api/sdrangel")?"sdrangel":
            context.Request.Path.StartsWithSegments("/api/openwebrx")?"openwebrx":null;
        if(bridge!=null && !receiverBridges.State()[bridge])
        {
            response.StatusCode=409;
            await response.WriteAsJsonAsync(new {error="Ponte desativada no gerenciador de integrações."});
            return;
        }
    }
    await next(context);
});
app.UseDefaultFiles();
var assetTypes=new Microsoft.AspNetCore.StaticFiles.FileExtensionContentTypeProvider();
assetTypes.Mappings[".cs8"]="application/octet-stream";
assetTypes.Mappings[".cadu"]="application/octet-stream";
assetTypes.Mappings[".onnx"]="application/octet-stream";
assetTypes.Mappings[".wasm"]="application/wasm";
app.UseStaticFiles(new StaticFileOptions { ContentTypeProvider=assetTypes });
LocalAssistant46.Map(app);
MediaFolders46.Map(app);
app.MapGet("/api/bridges",()=>Results.Ok(receiverBridges.State()));
app.MapGet("/api/openwebrx/status",async(int port,CancellationToken cancellation)=>
{
    try{return Results.Ok(await OpenWebRx.Read(port,cancellation));}
    catch(InvalidDataException e){return Results.BadRequest(new {error=e.Message});}
    catch(Exception e) when(e is HttpRequestException or OperationCanceledException or JsonException or IOException)
    {return Results.Json(new {error="OpenWebRX indisponível ou resposta inválida na porta local indicada."},statusCode:502);}
});
app.MapPost("/api/bridges/{id}",(string id,bool enabled)=>
{
    try{receiverBridges.Set(id,enabled);return Results.Ok(receiverBridges.State());}
    catch(ArgumentException e){return Results.BadRequest(new {error=e.Message});}
});

app.MapGet("/api/exchange",()=>Run(()=>Task.FromResult<IResult>(Results.Ok(exchange.List()))));
app.MapGet("/api/exchange/{name}",(string name,CancellationToken token)=>Run(async()=>Results.Bytes(await exchange.Read(name,token),"application/octet-stream")));
app.MapPost("/api/exchange",(HttpRequest request,CancellationToken token)=>Run(async()=>Results.Ok(new {name=await exchange.Deliver(request,token)})));
app.MapGet("/api/status", () => Results.Ok(new { tools = tools.Status(), observedUtc=DateTimeOffset.UtcNow, releaseVersion=release,exchangeEnabled=exchange.Enabled,hackrfN100=n100 is not null,n100Online=n100?.Online,
    system=System.Runtime.InteropServices.RuntimeInformation.OSDescription,
    architecture=System.Runtime.InteropServices.RuntimeInformation.ProcessArchitecture.ToString(),
    runtime=System.Runtime.InteropServices.RuntimeInformation.FrameworkDescription }));
app.MapPost("/api/decode/flex", (HttpRequest request, CancellationToken cancellation) => Run(() => FlexFileDecoder.Decode(request, cancellation)));
app.MapPost("/api/decode/mt63", (HttpRequest request,CancellationToken cancellation)=>Run(()=>Mt63Receiver.Decode(request,cancellation)));
app.MapPost("/api/decode/drm", (HttpRequest request) => Run(() => DrmBroadcastReceiver.Decode(request.HttpContext)));
app.MapPost("/api/decode/drm/mdi", (HttpRequest request) => Run(() => DrmBroadcastReceiver.Decode(request.HttpContext, mdi:true)));
app.MapPost("/api/workbench-snap", WorkbenchSnapshot.Pack);
app.MapGet("/api/wifi/local", () => Results.Ok(WifiSnapshot.Read()));
app.MapGet("/api/recording", () => Results.Ok(new {recording=segmentRecording.Status}));
app.MapGet("/api/recording/{id:guid}/diagnostics", (Guid id) =>
{
    var file=SegmentDiagnosticsPath(id);
    return File.Exists(file)?Results.File(file,"application/json"):
        Results.NotFound(new {error="A sessão ainda não tem diagnóstico salvo."});
});
app.MapPost("/api/recording/demo", (CancellationToken cancellation) => Run(async () =>
    Results.Ok(new { recordingId=await CreateDemoRecording(cancellation) })));
app.MapPost("/api/recording", (SegmentRequest request) =>
{
    if(request.Frequency is <1_000_000 or >6_000_000_000||request.Rate is not (8_000_000 or 10_000_000 or 16_000_000 or 20_000_000)||
       !ValidGain(request.Lna,request.Vga)||!ValidHackRfSerial(request.Serial)||request.Seconds is <1 or >600||request.Antenna is not {Length:>=1 and <=96})
        return Results.BadRequest(new {error="Informe parâmetros HackRF válidos e duração de 1 a 600 s."});
    var status=segmentRecording.Start(request,(recording,cancellation)=>
        RecordSegments(request,recording.Id,recording.TargetBytes,segmentRecording.Saved,cancellation));
    return status is null?Results.Conflict(new {error="Já há uma gravação segmentada em execução."}):Results.Accepted("/api/recording",status);
});
app.MapPost("/api/recording/{id:guid}/stop", (Guid id) => segmentRecording.Stop(id)?Results.Accepted():
    Results.Conflict(new {error="A gravação já encerrou ou pertence a outra sessão."}));
app.MapGet("/api/observations", async (CancellationToken cancellation) =>
    await Run(async ()=>Results.Ok(await observations.Recent(cancellation))));
app.MapPost("/api/observations", async (HttpRequest request,CancellationToken cancellation) =>
{
    if(!request.HasJsonContentType()||request.ContentLength is null or <2 or >4096)
        return Results.BadRequest(new {error="Envie uma observação em JSON de até 4 kB."});
    ObservationInput? input;
    try {input=await request.ReadFromJsonAsync<ObservationInput>(archiveJson,cancellation);}
    catch(JsonException) {return Results.BadRequest(new {error="Observação JSON inválida."});}
    if(input is null||input.Id==Guid.Empty||!double.IsFinite(input.Frequency)||input.Frequency is <1 or >6000||
        !double.IsFinite(input.Level)||input.Level is <-250 or >100||input.Source is not {Length:>=1 and <=96}||
        input.Antenna is not {Length:>=1 and <=96}||input.Setup is not {Length:<=400}||input.Note is not {Length:<=160})
        return Results.BadRequest(new {error="Preencha a origem, a antena e uma medição válida."});
    return await Run(async ()=>Results.Ok(await observations.Add(input,cancellation)));
});
app.MapGet("/api/telemetry", async (CancellationToken cancellation) =>
    await Run(async ()=>Results.Ok(await telemetry.Recent(cancellation))));
app.MapPost("/api/telemetry/presence", async (HttpRequest request,CancellationToken cancellation) =>
{
    if(!request.HasJsonContentType()||request.ContentLength is null or <2 or >300_000)
        return Results.BadRequest(new {error="Envie regras de presença em JSON."});
    SensorPresenceRequest? query;
    try{query=await request.ReadFromJsonAsync<SensorPresenceRequest>(archiveJson,cancellation);}
    catch(JsonException){return Results.BadRequest(new {error="Regras de presença inválidas."});}
    if(query?.Rules is not {Length:<=128}||query.NowUtc==default)
        return Results.BadRequest(new {error="Informe um horário UTC e até 128 regras."});
    var rules=new List<(SensorPresenceRule,SensorIdentity)>(query.Rules.Length);
    var keys=new HashSet<SensorIdentity>();
    foreach(var rule in query.Rules)
    {
        if(rule is null||SensorIdentity.FromKey(rule.Key) is not SensorIdentity identity||!keys.Add(identity)||
           rule.Minutes is <1 or >10080||rule.AbsentMinutes<=rule.Minutes||rule.AbsentMinutes>43200)
            return Results.BadRequest(new {error="Use sensores distintos e uma janela de ausência maior que a de atraso."});
        rules.Add((rule,identity));
    }
    return await Run(async ()=>Results.Ok(await telemetry.Presence(rules.ToArray(),query.NowUtc,cancellation)));
});
app.MapPost("/api/telemetry", async (HttpRequest request,CancellationToken cancellation) =>
{
    if(!request.HasJsonContentType()||request.ContentLength is null or <2 or >200_000)
        return Results.BadRequest(new {error="Envie até 200 kB de telemetria em JSON."});
    TelemetryRequest? batch;
    try{batch=await request.ReadFromJsonAsync<TelemetryRequest>(archiveJson,cancellation);}
    catch(JsonException){return Results.BadRequest(new {error="Lote JSON inválido."});}
    if(batch is null||batch.Id==Guid.Empty||batch.Source is not {Length:>=1 and <=160}||batch.Rows is not {Length:>=1 and <=500})
        return Results.BadRequest(new {error="O histórico aceita até 500 mensagens por lote identificado."});
    return await Run(async ()=>Results.Ok(await telemetry.Append(batch,cancellation)));
});
app.MapGet("/api/tracks/{kind}", async (string kind,CancellationToken cancellation) =>
    TrackArchive.IsKind(kind)?await Run(async ()=>Results.Ok(await tracks.Recent(kind,cancellation))):Results.NotFound());
app.MapGet("/api/tracks/{kind}/{id:guid}", async (string kind,Guid id,CancellationToken cancellation) =>
    TrackArchive.IsKind(kind)?await Run(async ()=>
    {
        var entry=await tracks.Read(kind,id,cancellation);
        return entry is not null?Results.Ok(entry):Results.NotFound();
    }):Results.NotFound());
app.MapPost("/api/tracks/{kind}", async (string kind,HttpRequest request,CancellationToken cancellation) =>
{
    if(!TrackArchive.IsKind(kind))return Results.NotFound();
    if(!request.HasJsonContentType()||request.ContentLength is null or <2 or >TrackArchive.MaxBytes)
        return Results.BadRequest(new {error="Envie uma sessão de trajetórias em JSON de até 2 MB."});
    TrackSnapshotRequest? input;
    try{input=await request.ReadFromJsonAsync<TrackSnapshotRequest>(archiveJson,cancellation);}
    catch(JsonException){return Results.BadRequest(new {error="Sessão JSON inválida."});}
    if(input is null||input.Id==Guid.Empty||string.IsNullOrWhiteSpace(input.Source)||input.Source.Length>160||
        input.Tracks is not {Length:>=1 and <=500}||!input.Tracks.All(track=>TrackArchive.IsTrack(track,kind)))
        return Results.BadRequest(new {error="Preencha a origem e informe até 500 alvos com trajetórias válidas."});
    return await Run(async ()=>Results.Ok(await tracks.Save(kind,input,cancellation)));
});
app.MapGet("/api/device/storage", () => Run(() =>
{
    var drive=ArchiveDrive();
    var limit=ReadArchiveLimit();
    var used=ArchiveUsage();
    var free=drive.AvailableFreeSpace;
    var room=Math.Max(0L,free-limit.ReserveBytes-16_384);
    if(limit.MaxBytes>0)room=Math.Min(room,Math.Max(0L,limit.MaxBytes-used));
    return Task.FromResult(Results.Ok(new
    {
        availableBytes=free, totalBytes=drive.TotalSize, usedBytes=used, roomBytes=room,
        limit.MaxBytes, limit.ReserveBytes, measuredUtc=DateTimeOffset.UtcNow
    }));
}));
app.MapPost("/api/device/storage", async (HttpRequest request,CancellationToken cancellation) =>
{
    if(!request.HasJsonContentType()||request.ContentLength is null or <2 or >1024)
        return Results.BadRequest(new {error="Envie o limite e a reserva em bytes."});
    ArchiveLimit? limit;
    try {limit=await request.ReadFromJsonAsync<ArchiveLimit>(archiveJson,cancellation);}
    catch(JsonException) {return Results.BadRequest(new {error="Limite de armazenamento inválido."});}
    if(limit is null||!ValidArchiveLimit(limit))return Results.BadRequest(new {error="Os valores devem ficar entre 0 e 100 TB."});
    return await Run(async ()=>
    {
        await archiveWrites.WaitAsync(cancellation);
        var pending=archivePolicyPath+".new";
        try
        {
            await File.WriteAllTextAsync(pending,JsonSerializer.Serialize(limit,archiveJson),cancellation);
            File.Move(pending,archivePolicyPath,true);
            return Results.Ok(limit);
        }
        finally
        {
            try {File.Delete(pending);}
            finally {archiveWrites.Release();}
        }
    });
});
app.MapGet("/api/reception/{session:guid}", (Guid session) =>
{
    lock(receiveFaults)
        return Results.Ok(new { error=receiveFaults.FirstOrDefault(item=>item.Session==session).Message,
            hackRf=hackRfDiagnostics.Read(session) });
});

void RecordReceiveFault(Guid? session,string message)
{
    if(session is not Guid id)return;
    lock(receiveFaults)
    {
        if(receiveFaults.Count>=16)receiveFaults.Dequeue();
        receiveFaults.Enqueue((id,message));
    }
}

app.MapGet("/api/sdrangel/summary", async (int port,CancellationToken cancellation) =>
{
    if(port is <1 or >65535)return Results.BadRequest(new {error="Escolha uma porta local de 1 a 65535."});
    return await Run(async () => Results.Ok(await SdrAngelSummary.LoadAsync(port,cancellation)));
});

var panelLayouts=Path.Combine(AppContext.BaseDirectory,"layout-paineis");
app.MapPost("/api/sdrangel/test-am",async (int port,int set,int channel,int? amplitude,CancellationToken cancellation)=>
{
    if(port is <1 or >65535||set is <0 or >255||channel is <0 or >255||amplitude is <0 or >127)
        return Results.BadRequest(new {error="Confira a porta, o dispositivo, o canal e a amplitude de 0 a 127."});
    return await Run(async()=>Results.Ok(await SdrAngelSummary.ReadAmAsync(port,set,channel,amplitude,cancellation)));
});
app.MapGet("/api/panel-bounds",()=>
{
    var saved=new Dictionary<string,int[]>();
    if(Directory.Exists(panelLayouts))
        foreach(var path in Directory.EnumerateFiles(panelLayouts,"*.bounds"))
        {
            try{if(JsonSerializer.Deserialize<int[]>(File.ReadAllText(path)) is {Length:4} bounds)
                saved[Path.GetFileNameWithoutExtension(path)]=bounds;}
            catch(JsonException){/* A damaged preference affects only this panel. */}
        }
    return Results.Ok(saved);
});
app.MapPost("/api/panel-bounds/{id}",(string id,int x,int y,int width,int height)=>
{
    if(id.Length is <1 or >120 || id.Any(c=>!char.IsAsciiLetterOrDigit(c)&&c!='-') ||
        x is < -65536 or >65536 || y is < -65536 or >65536 ||
        width is <200 or >16384 || height is <150 or >16384)
        return Results.BadRequest(new {error="Dimensões ou posição de janela inválidas."});
    Directory.CreateDirectory(panelLayouts);
    var dest=Path.Combine(panelLayouts,id+".bounds");
    var temp=dest+"."+Guid.NewGuid().ToString("N");
    try{File.WriteAllText(temp,JsonSerializer.Serialize(new[]{x,y,width,height}));File.Move(temp,dest,true);}
    finally{File.Delete(temp);}
    return Results.Ok();
});
app.MapGet("/api/panel-layout",()=>Results.Ok(Directory.Exists(panelLayouts)?
    Directory.EnumerateFiles(panelLayouts,"*.layout").ToDictionary(p=>Path.GetFileNameWithoutExtension(p),File.ReadAllText):
    new Dictionary<string,string>()));
app.MapPost("/api/panel-layout/{id}/{placement}",(string id,string placement)=>
{
    if(id.Length is <1 or >120 || id.Any(c=>!char.IsAsciiLetterOrDigit(c)&&c!='-') ||
        placement is not ("left" or "right" or "original" or "window"))
        return Results.BadRequest(new {error="Posição de painel inválida."});
    Directory.CreateDirectory(panelLayouts);
    var dest=Path.Combine(panelLayouts,id+".layout");
    if(placement=="original"){File.Delete(dest);return Results.Ok();}
    var temp=dest+"."+Guid.NewGuid().ToString("N");
    try{File.WriteAllText(temp,placement);File.Move(temp,dest,true);}
    finally{File.Delete(temp);}
    return Results.Ok();
});
app.MapGet("/api/analysis-review/{key}", async (string key,CancellationToken cancellation) =>
{
    if(!Regex.IsMatch(key,@"\A[a-f0-9]{64}\z"))return Results.BadRequest();
    var path=Path.Combine(AppContext.BaseDirectory,"revisoes-iq",key+".json");
    return await Run(async()=>File.Exists(path)?Results.Text(await File.ReadAllTextAsync(path,cancellation),"application/json"):Results.Json(new {}));
});
app.MapPost("/api/analysis-review/{key}", async (string key,HttpRequest request,CancellationToken cancellation) =>
{
    if(!Regex.IsMatch(key,@"\A[a-f0-9]{64}\z") || request.ContentLength is null or <2 or >2048)return Results.BadRequest();
    return await Run(async()=>{
        using var doc=await JsonDocument.ParseAsync(request.Body,cancellationToken:cancellation);
        var root=doc.RootElement;
        if(root.ValueKind!=JsonValueKind.Object || !root.TryGetProperty("decision",out var decision) ||
            decision.ValueKind!=JsonValueKind.String || decision.GetString() is not ("correct" or "wrong" or "noise"))return Results.BadRequest();
        var label=root.TryGetProperty("label",out var l)&&l.ValueKind==JsonValueKind.String?l.GetString()?.Trim():"";
        if(label?.Length>100)return Results.BadRequest();
        var result=new {key,decision=decision.GetString(),label,utc=DateTimeOffset.UtcNow};
        var directory=Directory.CreateDirectory(Path.Combine(AppContext.BaseDirectory,"revisoes-iq"));
        var pending=Path.Combine(directory.FullName,Guid.NewGuid().ToString("N")+".tmp");
        try{
            await File.WriteAllTextAsync(pending,JsonSerializer.Serialize(result),cancellation);
            File.Move(pending,Path.Combine(directory.FullName,key+".json"),true);
        }finally{if(File.Exists(pending))File.Delete(pending);}
        return Results.Json(result);
    });
});
app.MapGet("/api/voice-memory/{slot:int}", (int slot) =>
{
    if (slot is < 1 or > 5) return Results.BadRequest(new { error = "Escolha uma memória de 1 a 5." });
    var path = Path.Combine(AppContext.BaseDirectory, "voice-memory", slot + ".wav");
    return File.Exists(path) ? Results.File(path, "audio/wav") : Results.NoContent();
});
app.MapPut("/api/voice-memory/{slot:int}", async (int slot, HttpRequest request, CancellationToken cancellation) =>
{
    const int rate = 16000, maximum = 44 + rate * 2 * 90;
    if (slot is < 1 or > 5 || request.ContentLength is null or < 46 or > maximum)
        return Results.BadRequest(new { error = "Escolha uma memória de 1 a 5 e áudio de até 90 s." });
    return await Run(async () =>
    {
        var wav = new byte[(int)request.ContentLength.Value];
        await request.Body.ReadExactlyAsync(wav, cancellation);
        bool IsTag(int offset, string tag) => Encoding.ASCII.GetString(wav, offset, 4) == tag;
        int Int32At(int offset) => BinaryPrimitives.ReadInt32LittleEndian(wav.AsSpan(offset, 4));
        int Int16At(int offset) => BinaryPrimitives.ReadUInt16LittleEndian(wav.AsSpan(offset, 2));
        if (!IsTag(0,"RIFF") || !IsTag(8,"WAVE") || !IsTag(12,"fmt ") || !IsTag(36,"data") ||
            Int32At(4) != wav.Length-8 || Int32At(16) != 16 || Int16At(20) != 1 || Int16At(22) != 1 ||
            Int32At(24) != rate || Int32At(28) != rate*2 || Int16At(32) != 2 || Int16At(34) != 16 ||
            Int32At(40) != wav.Length-44 || wav.Length % 2 != 0)
            return Results.BadRequest(new { error = "Memória exige WAV PCM mono de 16 kHz." });
        var directory = Directory.CreateDirectory(Path.Combine(AppContext.BaseDirectory, "voice-memory"));
        var path = Path.Combine(directory.FullName, slot + ".wav");
        var pending = path + ".new-" + Guid.NewGuid().ToString("N");
        try
        {
            await File.WriteAllBytesAsync(pending, wav, cancellation);
            File.Move(pending, path, overwrite: true);
            return Results.NoContent();
        }
        finally { if (File.Exists(pending)) File.Delete(pending); }
    });
});
app.MapGet("/api/settings", async () =>
    await Run(async () => File.Exists(settings)
        ? Results.Text(await File.ReadAllTextAsync(settings), "application/json")
        : Results.Json(new { })));

app.MapPost("/api/settings", async (HttpRequest request, CancellationToken cancellation) =>
{
    if (request.ContentLength is null or < 2 or > 256000)
        return Results.BadRequest(new { error = "Ajustes acima do limite permitido." });
    return await Run(async () =>
    {
        try
        {
            using var document = await JsonDocument.ParseAsync(request.Body, cancellationToken: cancellation);
            if (document.RootElement.ValueKind != JsonValueKind.Object)
                return Results.BadRequest(new { error = "Os ajustes precisam ser um objeto JSON." });
            var pending = settings + ".new-" + Guid.NewGuid().ToString("N");
            try
            {
                await File.WriteAllTextAsync(pending, document.RootElement.GetRawText(), cancellation);
                File.Move(pending, settings, overwrite: true);
                return Results.Ok(new { });
            }
            finally { if (File.Exists(pending)) File.Delete(pending); }
        }
        catch (JsonException)
        {
            return Results.BadRequest(new { error = "JSON de configuração inválido." });
        }
    });
});

app.MapGet("/api/discovery/region", async (CancellationToken cancellation) =>
    await Run(async () => File.Exists(regionalPlanPath)
        ? Results.Text(await File.ReadAllTextAsync(regionalPlanPath,cancellation), "application/json")
        : Results.Json(new { plan = (RegionalBandPlan?)null })));

app.MapPost("/api/discovery/region", async (HttpRequest request,CancellationToken cancellation) =>
{
    if(request.ContentLength is null or <2 or >256_000)
        return Results.BadRequest(new {error="Use um catálogo regional JSON de até 256 kB."});
    return await Run(async () =>
    {
        RegionalBandPlan? plan;
        try { plan=await JsonSerializer.DeserializeAsync<RegionalBandPlan>(request.Body,archiveJson,cancellation); }
        catch(JsonException) { return Results.BadRequest(new {error="JSON de catálogo regional inválido."}); }
        if(plan is null || !plan.IsValid())
            return Results.BadRequest(new {error="Informe região, edição, data, fonte e faixas em Hz entre 1 MHz e 6 GHz."});
        plan=plan with { Bands=plan.Bands.OrderBy(band=>band.StartHz).ThenBy(band=>band.EndHz).ToArray() };
        var pending=regionalPlanPath+".new-"+Guid.NewGuid().ToString("N");
        try
        {
            var document=JsonSerializer.Serialize(new {plan},archiveJson);
            await File.WriteAllTextAsync(pending,document,cancellation);
            File.Move(pending,regionalPlanPath,overwrite:true);
            return Results.Text(document,"application/json");
        }
        finally { if(File.Exists(pending))File.Delete(pending); }
    });
});

app.MapGet("/api/baseline", async (string key, CancellationToken cancellation) =>
{
    if (key.Length is < 2 or > 320) return Results.BadRequest(new { error = "Perfil de varredura inválido." });
    return await Run(async () =>
    {
        var file=BaselinePath(key);
        ScanBaseline? profile=null;
        if(File.Exists(file))
        {
            try { profile=JsonSerializer.Deserialize<ScanBaseline>(await File.ReadAllTextAsync(file,cancellation),archiveJson); }
            catch(JsonException) { }
        }
        return Results.Ok(new { profile });
    });
});
app.MapPost("/api/baseline", async (HttpRequest request, CancellationToken cancellation) =>
{
    if (!request.HasJsonContentType()) return Results.BadRequest(new { error = "Envie a linha de base em JSON." });
    if (request.ContentLength is null or < 2 or > 180_000) return Results.BadRequest(new { error = "Linha de base fora do limite." });
    ScanBaseline? profile;
    try { profile=await request.ReadFromJsonAsync<ScanBaseline>(archiveJson,cancellation); }
    catch(JsonException) { return Results.BadRequest(new { error = "Linha de base inválida." }); }
    if (profile?.Key is not { Length: >=2 and <=320 } || profile.Passes is <3 or >60 ||
        profile.Counts?.Length!=columns||profile.Median?.Length!=columns||profile.Mad?.Length!=columns)
        return Results.BadRequest(new { error = "A linha de base precisa de pelo menos três passagens e 2.048 bins." });
    for (var i=0;i<columns;i++)
    {
        var count=profile.Counts[i];
        if(count<0||count>profile.Passes||count<3&&(profile.Median[i]!=null||profile.Mad[i]!=null)||
            count>=3&&(profile.Median[i] is not double level||!double.IsFinite(level)||
                       profile.Mad[i] is not double spread||!double.IsFinite(spread)||spread<0))
            return Results.BadRequest(new { error = "Dados de referência de bin inválidos." });
    }
    return await Run(async () =>
    {
        Directory.CreateDirectory(discovery);
        var file=BaselinePath(profile.Key);
        var pending=file+".new-"+Guid.NewGuid().ToString("N");
        try
        {
            await File.WriteAllTextAsync(pending,JsonSerializer.Serialize(profile,archiveJson),cancellation);
            File.Move(pending,file,true);
            return Results.Ok(new { profile });
        }
        finally { if (File.Exists(pending)) File.Delete(pending); }
    });
});

string BaselinePath(string key)
{
    var hash=Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(key)));
    return Path.Combine(discovery,hash+".json");
}

IEnumerable<ArchiveEntry> ArchiveItems()
{
    if(!Directory.Exists(archive))return [];
    return Directory.EnumerateFiles(archive, "*.json").Select(path =>
    {
        try { return JsonSerializer.Deserialize<ArchiveEntry>(File.ReadAllText(path)); }
        catch (Exception ex) when (ex is IOException or JsonException) { return null; }
    }).OfType<ArchiveEntry>();
}

bool MatchesArchive(ArchiveEntry entry,string query)
{
    if(query.Length==0)return true;
    var frequency=(entry.Frequency/1_000_000m).ToString("0.000###",CultureInfo.InvariantCulture);
    var compare=CultureInfo.GetCultureInfo("pt-BR").CompareInfo;
    return new[]{entry.Source,entry.Note,entry.Antenna,entry.Setup,frequency,frequency.Replace('.',','),
        entry.Time?.ToUniversalTime().ToString("O",CultureInfo.InvariantCulture)}.Concat(entry.Tags??[]).Any(value=>value is not null&&
        compare.IndexOf(value,query,CompareOptions.IgnoreCase|CompareOptions.IgnoreNonSpace)>=0);
}

app.MapGet("/api/library", (Guid? recording,long? frequency,int? rate) =>
{
    var matching=frequency.HasValue||rate.HasValue;
    if(matching&&(recording.HasValue||frequency is not (>=1_000_000 and <=6_000_000_000)||
        rate is not (>=minimumArchiveRate and <=20_000_000)))
        return Results.BadRequest(new {error="Informe frequência e taxa I/Q válidas para consultar o Arquivo."});
    var entries=ArchiveItems();
    if(recording is Guid session)
        return Results.Ok(entries.Where(entry=>entry.RecordingSession==session).OrderBy(entry=>entry.Segment).Take(1000).ToArray());
    if(matching)
        return Results.Ok(entries.Where(entry=>entry.Frequency==frequency&&entry.Rate==rate)
            .OrderByDescending(entry=>entry.Time).ToArray());
    return Results.Ok(entries.OrderByDescending(entry=>entry.Time).Take(500).ToArray());
});

app.MapGet("/api/library/page", (string? q,int? offset,int? size) =>
{
    var query=q?.Trim()??"";
    int pageOffset=offset??0,pageSize=size??50;
    if(query.Length>120||pageOffset<0||pageSize is not (25 or 50 or 100))
        return Results.BadRequest(new {error="Revise o filtro e o tamanho da página do Arquivo."});
    var entries=ArchiveItems().ToArray();
    var matched=entries.Where(entry=>MatchesArchive(entry,query)).
        OrderByDescending(entry=>entry.Time).ThenBy(entry=>entry.Id,StringComparer.Ordinal).ToArray();
    pageOffset=Math.Min(pageOffset/pageSize,Math.Max(0,matched.Length-1)/pageSize)*pageSize;
    return Results.Ok(new {items=matched.Skip(pageOffset).Take(pageSize),offset=pageOffset,size=pageSize,
        total=entries.Length,matched=matched.Length,bytes=matched.Sum(entry=>(decimal)entry.Bytes)});
});

app.MapGet("/api/library/index", (string? q) =>
{
    var query=q?.Trim()??"";
    if(query.Length>120)return Results.BadRequest(new {error="Use até 120 caracteres no filtro do Arquivo."});
    return Results.Ok(ArchiveItems().Where(entry=>MatchesArchive(entry,query)).
        OrderByDescending(entry=>entry.Time).ThenBy(entry=>entry.Id,StringComparer.Ordinal));
});

app.MapPost("/api/library", async (HttpRequest request, CancellationToken cancellation) =>
{
    if (!long.TryParse(request.Query["frequency"], out var frequency) || frequency is < 1_000_000 or > 6_000_000_000 ||
        !int.TryParse(request.Query["rate"], out var rate) || rate is < minimumArchiveRate or > 20_000_000 ||
        request.ContentLength is null or < 2 or > archiveBytes || request.ContentLength % 2 != 0)
        return Results.BadRequest(new { error = "Captura fora dos limites do arquivo local." });
    var bodyLimit = request.HttpContext.Features.Get<IHttpMaxRequestBodySizeFeature>();
    if (bodyLimit is { IsReadOnly: false })
        bodyLimit.MaxRequestBodySize = archiveBytes;
    if (!TryArchiveTags(request.Query["tag"], out var tags))
        return Results.BadRequest(new { error = "Use até 12 etiquetas de até 24 caracteres." });
    var profileText = request.Query["radio"].ToString();
    RadioProfile? radio = null;
    if (profileText.Length > 0)
    {
        try
        {
            if (profileText.Length <= 512)
                radio = JsonSerializer.Deserialize<RadioProfile>(profileText, archiveJson);
        }
        catch (JsonException) { }
        if (radio is null || radio.Mode is not ("AM" or "SAM" or "DSB" or "FM" or "WFM" or "USB" or "LSB" or "CW" or "CW-R") ||
            radio.TunedHz is < 1_000_000 or > 6_000_000_000 ||
            radio.Bandwidth is < 200 or > 20_000 || radio.ChannelWidth is < 0 or > 220_000 ||
            radio.Squelch is < 0 or > 95 || radio.Deemphasis is not (0 or 50 or 75) ||
            radio.SquelchHysteresis is not (null or 0 or 2 or 4 or 6 or 10) ||
            radio.SquelchHoldMs is not (null or 0 or 35 or 80 or 150 or 300 or 600) ||
            radio.AudioAgc is not (null or "off" or "fast" or "medium" or "slow") ||
            radio.AudioNotchHz is < 40 or > 3500 || radio.AudioNotchWidth is < 20 or > 600 ||
            radio.NoiseBlanker is < 1 or > 3 || radio.NoiseReduction is < 1 or > 3 ||
            radio.NoiseBlankerWidthMs is not (null or 0 or 1 or 3 or 10) ||
            radio.NoiseBlankerRejectionDb is not (null or 0 or 10 or 30 or 40) ||
            radio.FmStereoSeparation is < 0 or > 100 ||
            radio.IfGainDb is < -24 or > 12 ||
            radio.PbtLow is < -50000 or > 50000 || radio.PbtHigh is < -50000 or > 50000 ||
            radio.CwPitch is < 250 or > 1200 || radio.CwApfHz is not (null or 0 or 45 or 75 or 120 or 200) ||
            radio.CwApfCenter is not (null or 0 or (>=250 and <=1200)) || radio.CwApfGainDb is < -12 or > 12 ||
            radio.RitHz is int rit && (rit is < -9990 or > 9990 || rit % 10 != 0 || radio.TunedHz + rit is < 1_000_000 or > 6_000_000_000))
            return Results.BadRequest(new { error = "Perfil de sintonia inválido." });
    }
    var originText = request.Query["parent"].ToString();
    Guid? parent = null;
    if (originText.Length > 0)
    {
        if (!Guid.TryParseExact(originText, "N", out var id))
            return Results.BadRequest(new { error = "Origem do recorte inválida." });
        parent = id;
    }
    var offsetText = request.Query["firstSample"].ToString();
    long firstSample = 0;
    if (offsetText.Length > 0 && (!long.TryParse(offsetText, out firstSample) || firstSample is < 0 or > 9_007_199_254_740_991L))
        return Results.BadRequest(new { error = "Posição inicial do recorte inválida." });
    SessionClipOrigin? sessionClipOrigin = null;
    var sessionOriginText=request.Query["sessionClipOrigin"].ToString();
    if(sessionOriginText.Length>0)
    {
        try
        {
            if(sessionOriginText.Length<=3600)
                sessionClipOrigin=JsonSerializer.Deserialize<SessionClipOrigin>(sessionOriginText,archiveJson);
        }
        catch(JsonException) { }
        if(!ValidSessionClipOrigin(sessionClipOrigin,firstSample,request.ContentLength.Value/2))
            return Results.BadRequest(new {error="Mapa de origem da sessão inválido ou descontínuo."});
    }
    ArchiveSessionLoss? sessionLoss=null;
    if(request.Query.TryGetValue("sessionLoss",out var lossInput))
    {
        try
        {
            if(lossInput.Count==1 && lossInput[0] is {Length:>0 and <=512} rawLoss)
                sessionLoss=JsonSerializer.Deserialize<ArchiveSessionLoss>(rawLoss);
        }
        catch(JsonException) { }
        if(sessionLoss?.Valid()!=true)
            return Results.BadRequest(new {error="Contador agregado da sessão inválido."});
    }
    ChannelSourceRegion? sourceRegion=null;
    var sourceRegionText=request.Query["sourceRegion"].ToString();
    if(sourceRegionText.Length>0)
    {
        try
        {
            if(sourceRegionText.Length<=4000)
                sourceRegion=JsonSerializer.Deserialize<ChannelSourceRegion>(sourceRegionText,archiveJson);
        }
        catch(JsonException) { }
        if(sourceRegion?.Fits(rate,frequency,request.ContentLength.Value/2)!=true)
            return Results.BadRequest(new {error="Região de origem do canal incompatível com os dados."});
    }
    var triggerText = request.Query["triggerSample"].ToString();
    long? triggerSample = null;
    if (triggerText.Length > 0)
    {
        if (!long.TryParse(triggerText, out var marker) || marker < 0 || marker >= request.ContentLength.Value / 2)
            return Results.BadRequest(new { error = "O disparo está fora das amostras da captura." });
        triggerSample = marker;
    }
    return await Run(async () =>
    {
        if(ArchiveDrive().AvailableFreeSpace<request.ContentLength.Value+16_384)
            return Results.Json(new {error="O volume do Arquivo está sem espaço para esta captura."},statusCode:507);
        Directory.CreateDirectory(archive);
        var note = request.Query["note"].ToString();
        var source = request.Query["source"].ToString();
        var antenna = request.Query["antenna"].ToString();
        var setup = request.Query["setup"].ToString();
        DateTimeOffset.TryParse(request.Query["time"], out var captured);
        DateTimeOffset? originUtc=request.Query["timeUnknown"]=="1"?null:captured==default?DateTimeOffset.UtcNow:captured;
        var entry = new ArchiveEntry(Guid.NewGuid().ToString("N"), originUtc,
            frequency, rate, request.ContentLength.Value, note[..Math.Min(200, note.Length)], source[..Math.Min(160, source.Length)],
            antenna[..Math.Min(45, antenna.Length)], setup[..Math.Min(90, setup.Length)], radio, parent, firstSample, triggerSample,
            Tags: tags.Length > 0 ? tags : null,SessionClipOrigin:sessionClipOrigin,SourceRegion:sourceRegion,SessionLoss:sessionLoss,Desk:request.Query["desk"].ToString());
        return Results.Ok(await StoreArchive(entry,request.Body,cancellation));
    });
});

app.MapGet("/api/library/{id:guid}", (Guid id) =>
{
    var file = IqPath46(id);
    return File.Exists(file)&&(!scheduledArchive.Pending(id)||scheduledArchive.Published(id)) ? Results.File(file, "application/octet-stream", enableRangeProcessing:true) : Results.NotFound();
});

app.MapGet("/api/library/{id:guid}/annotation", (Guid id) =>
    ReadArchiveMetadata(id) is { } entry ? Results.Ok(new {entry.Note,entry.Tags,entry.Revision,entry.AnnotatedUtc}) :
        Results.NotFound(new {error="Metadados da captura indisponíveis."}));

app.MapGet("/api/library/{id:guid}/record", (Guid id) =>
    ReadArchiveMetadata(id) is { } entry ? Results.Ok(entry) :
        Results.NotFound(new {error="Metadados da captura indisponíveis."}));

app.MapPost("/api/library/{id:guid}/annotation", (Guid id,ArchiveAnnotation request,CancellationToken cancellation) =>
    Run(async () =>
    {
        var note=request.Note?.Trim()??"";
        if(note.Length>200||request.Revision<0||!TryArchiveTags(request.Tags??[],out var tags))
            return Results.BadRequest(new {error="Use uma anotação de até 200 caracteres e 12 etiquetas de até 24 caracteres."});
        await archiveWrites.WaitAsync(cancellation);
        try
        {
            var old=ReadArchiveMetadata(id);
            if(old is null)return Results.NotFound(new {error="Metadados da captura indisponíveis."});
            if(old.Revision!=request.Revision)
                return Results.Conflict(new {error="A anotação mudou em outra sessão. Carregue a versão salva antes de editar."});
            var updated=old with {Note=note,Tags=tags,
                Revision=old.Revision+1,AnnotatedUtc=DateTimeOffset.UtcNow};
            var destination=Path.Combine(archive,id.ToString("N")+".json");
            var pending=destination+".annotation-"+Guid.NewGuid().ToString("N");
            try
            {
                await File.WriteAllTextAsync(pending,JsonSerializer.Serialize(updated),cancellation);
                cancellation.ThrowIfCancellationRequested();
                File.Move(pending,destination,overwrite:true);
            }
            finally {if(File.Exists(pending))File.Delete(pending);}
            return Results.Ok(updated);
        }
        finally {archiveWrites.Release();}
    }));

app.MapGet("/api/library/{id:guid}/integrity", async (Guid id, CancellationToken cancellation) =>
    await Run(async () =>
    {
        var entry=ReadArchiveMetadata(id);
        if(entry is null)return Results.NotFound(new {error="Metadados da captura indisponíveis."});
        var (state,actualBytes,sha256)=await InspectArchiveIq(id,entry,cancellation);
        if(state=="missing")return Results.Ok(new {state,expectedBytes=entry.Bytes});
        if(state is "size" or "legacy")return Results.Ok(new {state,expectedBytes=entry.Bytes,actualBytes});
        return Results.Ok(new {state,expectedBytes=entry.Bytes,actualBytes,sha256,expectedSha256=entry.Sha256});
    }));

app.MapPost("/api/n100/reconnect", async (CancellationToken cancellation) =>
    await Run(async () =>
    {
        if(n100 is null)throw new InvalidOperationException("Inicie pelo HackRF-no-N100.cmd para usar o N100.");
        await using var reservation=await tools.Reserve(cancellation,wait:false,receiver:ReceiverFamily.HackRf);
        var existing=n100.Online;
        await n100.Ready(cancellation);
        return Results.Ok(new {existing,online=n100.Online});
    }));

app.MapPost("/api/device", async (CancellationToken cancellation) =>
    await Run(async () =>
    {
        var result = await tools.Hardware("hackrf_info", [], TimeSpan.FromSeconds(8), cancellation);
        static string Field(string block, string name) =>
            Regex.Match(block, "^" + Regex.Escape(name) + @":\s*([^\r\n]+)", RegexOptions.Multiline |
                RegexOptions.IgnoreCase).Groups[1].Value.Trim();
        var devices = Regex.Split(result.Output, @"(?m)^Found HackRF[^\r\n]*").Skip(1).Select(block => new
        {
            model = Field(block, "Board ID Number"),
            serial = Field(block, "Serial number"),
            firmware = Field(block, "Firmware Version")
        }).ToArray();
        return Results.Ok(new { output = result.Output, detected = devices.Length > 0, devices });
    }));

app.MapPost("/api/device/hackrf-clock", async (string? serial,CancellationToken cancellation) =>
    await Run(async () =>
    {
        if(!ValidHackRfSerial(serial))
            return Results.BadRequest(new {error="Selecione o número de série completo do HackRF."});
        await using var reservation=await tools.Reserve(cancellation,wait:false,receiver:ReceiverFamily.HackRf);
        var result=await tools.Run("hackrf_clock",[..HackRfSerialArguments(serial),"-i"],TimeSpan.FromSeconds(8),cancellation);
        var matches=Regex.Matches(result.Output,
            @"(?m)^CLKIN status: (?<state>clock signal detected|no clock signal detected)\s*$",RegexOptions.CultureInvariant);
        if(matches.Count!=1)
            throw new InvalidOperationException("O estado do CLKIN não pôde ser identificado na resposta do utilitário.");
        var detected=matches[0].Groups["state"].Value=="clock signal detected";
        return Results.Ok(new {serial,detected,observedUtc=DateTimeOffset.UtcNow,tool="hackrf_clock -i"});
    }));

app.MapPost("/api/device/operacake", async (string? serial, CancellationToken cancellation) =>
    await Run(async () =>
    {
        var selected=serial?.Trim()??"";
        if(selected.Length>0&&!Regex.IsMatch(selected,@"\A[0-9a-fA-F]{8,32}\z"))
            return Results.BadRequest(new {error="Escolha um número de série HackRF válido."});
        var result=await tools.Hardware("hackrf_operacake",
            selected.Length>0?["-d",selected,"-l"]:["-l"],TimeSpan.FromSeconds(8),cancellation);
        var text=result.Output.Trim();
        const string prefix="Opera Cakes found:";
        var lines=text.Split('\n',StringSplitOptions.RemoveEmptyEntries|StringSplitOptions.TrimEntries);
        if(lines.Length==1&&lines[0].Equals(prefix+" None",StringComparison.Ordinal))
            return Results.Ok(new {boards=Array.Empty<object>(),serial=selected,output=text});
        if(lines.Length<2||lines.Length>9||!lines[0].Equals(prefix,StringComparison.Ordinal))
            throw new InvalidOperationException("A resposta de inventário do Opera Cake não foi reconhecida.");
        var boards=new List<object>();
        var addresses=new HashSet<int>();
        foreach(var line in lines.Skip(1))
        {
            var match=Regex.Match(line,@"\AAddress: ([0-7])\s+Switching mode: (manual|frequency|time|unknown)\z");
            if(!match.Success||!addresses.Add(match.Groups[1].Value[0]-'0'))
                throw new InvalidOperationException("A resposta tem um endereço ou modo Opera Cake inválido.");
            boards.Add(new {address=match.Groups[1].Value[0]-'0',mode=match.Groups[2].Value});
        }
        return Results.Ok(new {boards,serial=selected,output=text});
    }));

app.MapPost("/api/device/operacake/profile",async(string serial,int address,string profile,CancellationToken cancellation)=>
    await Run(async ()=>
    {
        if(!Regex.IsMatch(serial,@"\A[0-9a-fA-F]{32}\z") || address is <0 or >7 ||
            profile is not ("vhf" or "uhf" or "manual"))
            return Results.BadRequest(new {error="Selecione o serial completo, o endereço e o perfil de antenas."});
        await using var reservation=await tools.Reserve(cancellation,false);
        string target=address.ToString(CultureInfo.InvariantCulture);
        async Task<string> ReadMode(){
            var probe=await tools.Run("hackrf_operacake",["-d",serial,"-l"],TimeSpan.FromSeconds(8),cancellation);
            var lines=probe.Output.Trim().Split('\n',StringSplitOptions.RemoveEmptyEntries|StringSplitOptions.TrimEntries);
            if(lines.Length!=2 || lines[0]!="Opera Cakes found:")
                throw new InvalidOperationException("A tabela de faixas é compartilhada. Selecione um HackRF com uma única placa Opera Cake.");
            var match=Regex.Match(lines[1],@"\AAddress: ([0-7])\s+Switching mode: (manual|frequency|time)\z");
            if(!match.Success||match.Groups[1].Value!=target)
                throw new InvalidOperationException("O endereço ou o modo da placa mudou. Leia novamente o inventário.");
            return match.Groups[2].Value;
        }
        var mode=await ReadMode();
        if(profile!="manual"){
            if(mode!="manual")return Results.BadRequest(new {error="Retorne primeiro ao modo manual para substituir a tabela de faixas."});
            string[] ranges=profile=="vhf"?["A1:1:99","A2:100:6000"]:["B1:1:449","B2:450:6000"];
            await tools.Run("hackrf_operacake",["-d",serial,"-f",ranges[0],"-f",ranges[1]],TimeSpan.FromSeconds(8),cancellation);
        }
        var next=profile=="manual"?"manual":"frequency";
        if(mode!=next)await tools.Run("hackrf_operacake",["-d",serial,"-o",target,"-m",next],TimeSpan.FromSeconds(8),cancellation);
        if(await ReadMode()!=next)throw new InvalidOperationException("O modo solicitado não foi confirmado pelo inventário da placa.");
        return Results.Ok(new {serial,address,profile,mode=next,portConfirmed=false});
    }));

app.MapPost("/api/tv/windows-preview", tvWindowsPreview.Convert);
app.MapPost("/api/tv/tuner",async(string source,int adapter,long frequency,int packets,string? delivery,int? bandwidth,int? symbols,string? polarity,int? loMHz,string? modulation,CancellationToken cancellation)=>
    await Run(async ()=>
    {
        delivery??="ISDB-T";
        bool isIsdb=delivery=="ISDB-T";
        bool satellite=delivery is "DVB-S" or "DVB-S2";
        modulation??=delivery=="DVB-S2"?"8-PSK":"QPSK";
        int width=bandwidth??(isIsdb?6000000:8000000);
        if(satellite && (symbols is null or <100000 or >65000000 || polarity is not ("horizontal" or "vertical") ||
            !(modulation=="QPSK" || delivery=="DVB-S2" && modulation=="8-PSK") ||
            loMHz is null or <1000 or >20000 || frequency is <3_000_000_000 or >15_000_000_000 ||
            Math.Abs(frequency-loMHz.Value*1_000_000L) is <950000000 or >2150000000))
            return Results.BadRequest(new {error="Confira o transponder, a polarização, o oscilador e a FI de 950 a 2150 MHz."});
        if(!satellite && (delivery is not ("ISDB-T" or "DVB-T" or "DVB-T2") || (isIsdb?width!=6000000:width is not (5000000 or 6000000 or 7000000 or 8000000))) ||
           source is not ("example" or "bda") || adapter is <0 or >31 ||
           (!satellite && (isIsdb?frequency is <470_000_000 or >698_000_000:frequency is <174_000_000 or >862_000_000)) ||
           packets is <100 or >65536)return Results.BadRequest(new {error="Confira o tuner, a frequência UHF e a quantidade de pacotes TS."});
        await using var reservation=await tools.Reserve(cancellation,false);
        string? emulator=null;
        try{
            var args=new List<string>{"-I","dvb"};
            if(source=="example"){
                string filename=isIsdb?"Exemplo-TV-HD-1seg.ts":"Exemplo-DVB-HD.ts";
                var sample=Path.GetFullPath(Path.Combine(AppContext.BaseDirectory,"..",filename));
                if(!File.Exists(sample))sample=Path.Combine(AppContext.BaseDirectory,"examples",filename);
                if(!File.Exists(sample))throw new InvalidOperationException("O multiplex de demonstração está ausente do portátil.");
                emulator=Path.Combine(Path.GetTempPath(),"rf95-tuner-"+Guid.NewGuid().ToString("N")+".xml");
                var channel=new System.Xml.Linq.XElement("channel",new System.Xml.Linq.XAttribute("delivery",delivery),
                    new System.Xml.Linq.XAttribute("frequency",satellite?11_500_000_000L:isIsdb?473142857:delivery=="DVB-T"?506000000:522000000),
                    new System.Xml.Linq.XAttribute("file",sample));
                if(satellite){
                    channel.SetAttributeValue("symbol_rate",27500000);
                    channel.SetAttributeValue("polarization","horizontal");
                    channel.SetAttributeValue("modulation",delivery=="DVB-S2"?"8-PSK":"QPSK");
                }else channel.SetAttributeValue("bandwidth",isIsdb?6000000:8000000);
                var model=new System.Xml.Linq.XElement("tsduck",channel);
                model.Save(emulator);args.AddRange(["--device-name",emulator]);
            }else args.AddRange(["--adapter",adapter.ToString(CultureInfo.InvariantCulture)]);
            args.AddRange(["--delivery-system",delivery,"--frequency",frequency.ToString(CultureInfo.InvariantCulture)]);
            if(satellite)args.AddRange(["--symbol-rate",symbols!.Value.ToString(CultureInfo.InvariantCulture),"--polarity",polarity!,
                "--lnb",loMHz!.Value.ToString(CultureInfo.InvariantCulture),"--modulation",modulation]);
            else args.AddRange(["--bandwidth",width.ToString(CultureInfo.InvariantCulture)]);
            args.AddRange(["--receive-timeout","3000","-P","until","--packets",packets.ToString(CultureInfo.InvariantCulture),"-O","file","-"]);
            var ts=await tools.RunBinary("tsp",args.ToArray(),packets*188,TimeSpan.FromSeconds(20),cancellation);
            if(ts.Length!=packets*188)throw new InvalidOperationException($"Captura incompleta: {ts.Length/188} de {packets} pacotes TS.");
            for(int i=0;i<ts.Length;i+=188)if(ts[i]!=0x47)throw new InvalidOperationException("Perda de sincronismo na saída do tuner.");
            return Results.File(ts,"video/mp2t");
        }finally{if(emulator!=null)File.Delete(emulator);}
    }));

app.MapPost("/api/pluto/device", async (CancellationToken cancellation) =>
    await Run(async () =>
    {
        await RequirePlutoTunnel(cancellation);
        var result = await tools.Hardware("iio_attr", ["-u", plutoUri, "-C"], TimeSpan.FromSeconds(8), cancellation);
        var detected = result.Output.Contains("PlutoSDR", StringComparison.OrdinalIgnoreCase) || result.Output.Contains("ad9361-phy,model");
        var limits = detected ? await PlutoLimits(cancellation) : (325_000_000L, 3_800_000_000L);
        return Results.Ok(new { detected, output = result.Output[..Math.Min(result.Output.Length, 14000)], low = limits.Item1, high = limits.Item2 });
    }));

app.MapPost("/api/pluto/tunnel", async (CancellationToken cancellation) =>
    await Run(async () =>
    {
        if (await PlutoTunnelOpen(cancellation)) return Results.Ok(new { alreadyOpen = true });
        var folder = Directory.GetParent(AppContext.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar))?.FullName;
        var launcher = folder is null ? "" : Path.Combine(folder, "Pluto-no-N100.cmd");
        if (!File.Exists(launcher))
            throw new InvalidOperationException("Abra Pluto-no-N100.cmd na pasta extraída do pacote.");
        Process.Start(new ProcessStartInfo(launcher) { UseShellExecute = true, WorkingDirectory = folder! })?.Dispose();
        return Results.Ok(new { alreadyOpen = false });
    }));

app.MapPost("/api/soapy/listen",async (SoapyListener request,HttpResponse response,CancellationToken cancellation)=>
{
    if(request.Driver is not ("rtlsdr" or "airspy" or "lime" or "rf95test") ||
       request.Frequency is <1_000_000 or >4_294_967_295 || request.Rate is <192_000 or >10_000_000)
        return Results.BadRequest(new {error="Perfil, frequência ou taxa SoapySDR inválida."});
    return await Run(async ()=>
    {
        await using var reservation=await tools.Reserve(cancellation);
        response.ContentType="application/octet-stream";
        response.Headers["Cache-Control"]="no-store";
        response.Headers["X-IQ-Rate"]=Number(request.Rate);
        response.Headers["X-IQ-Frequency"]=Number(request.Frequency);
        response.Headers["X-IQ-Source"]=request.Driver;
        await tools.Stream("soapy-receive",[request.Driver,Number(request.Frequency),Number(request.Rate),"--listen"],
            async (source,progress,deadline)=>
            {
                var block=new byte[65536];
                int count;
                while((count=await source.ReadAsync(block,deadline))>0)
                {
                    progress();
                    await response.Body.WriteAsync(block.AsMemory(0,count),deadline);
                }
            },TimeSpan.FromSeconds(12),cancellation);
        if(!response.HasStarted)throw new InvalidOperationException("O receptor SoapySDR não entregou amostras.");
        return Results.Empty;
    },response);
});

app.MapPost("/api/soapy/capture",async (SoapyCapture request,HttpResponse response,CancellationToken cancellation)=>
{
    if(request.Driver is not ("rtlsdr" or "airspy" or "lime" or "rf95test") ||
       request.Frequency is <1_000_000 or >4_294_967_295 || request.Rate is <192_000 or >10_000_000 ||
       request.Samples is <4096 or >2_000_000)
        return Results.BadRequest(new {error="Perfil, frequência, taxa ou tamanho SoapySDR inválido."});
    return await Run(async ()=>
    {
        var file=Path.Combine(Path.GetTempPath(),$"rf95-soapy-{Guid.NewGuid():N}.ci8");
        try
        {
            await using var reservation=await tools.Reserve(cancellation,false);
            var started=DateTimeOffset.UtcNow;
            var module=request.Driver switch{"rtlsdr"=>"rtlsdrSupport.dll","airspy"=>"airspySupport.dll","lime"=>"LMS7Support.dll",_=>""};
            if(request.Front!=null||request.Driver=="rf95test"||File.Exists(Path.Combine(AppContext.BaseDirectory,"tools","soapy","modules",module))||!tools.Available("rx_sdr")){
                List<string> args=[request.Driver,Number(request.Frequency),Number(request.Rate),Number(request.Samples)];
                if(request.Front is {} front){
                    if(!Regex.IsMatch(front.Serial??"", @"\A[A-Za-z0-9_.:\-]{1,128}\z")||
                       front.Key is not ("LNA" or "AMP" or "PREAMP" or "ATT" or "ATTENUATOR" or "biastee" or "bias_tee" or "BIAS_TEE" or "biasT_ctrl") ||
                       !double.IsFinite(front.Value))return Results.BadRequest(new{error="Controle ou identidade inválida."});
                    args.AddRange(["--set",front.Serial!,front.Key,front.Value.ToString("R",CultureInfo.InvariantCulture)]);
                }
                // A helper changing RF controls must finish its restore/readback even after an HTTP disconnect.
                cancellation.ThrowIfCancellationRequested();
                byte[] native;
                try {
                    native=await tools.RunBinary("soapy-receive",args.ToArray(),
                    request.Samples*2,TimeSpan.FromSeconds(20),request.Front is null?cancellation:CancellationToken.None);
                } catch(TimeoutException e) when(request.Front is not null) {
                    throw new InvalidOperationException("Tempo esgotado. Restauração do controle de RF não confirmada. Confira a placa antes de continuar.",e);
                }
                cancellation.ThrowIfCancellationRequested();
                if(native.Length!=request.Samples*2)throw new InvalidOperationException("Trecho nativo SoapySDR incompleto.");
                response.Headers["X-IQ-Time"]=started.ToString("O",CultureInfo.InvariantCulture);
                if(request.Front!=null)response.Headers["X-RF95-Front"]="verified-restored";
                response.Headers["X-IQ-Engine"]="SoapySDR";return Results.File(native,"application/octet-stream");
            }
            await tools.Run("rx_sdr",["-d","driver="+request.Driver,"-f",Number(request.Frequency),"-s",Number(request.Rate),
                "-I","CS16","-F","CS8","-n",Number(request.Samples),file],TimeSpan.FromSeconds(20),cancellation);
            if(!File.Exists(file)||new FileInfo(file).Length!=2L*request.Samples)
                throw new InvalidOperationException("Captura SoapySDR incompleta. Confira o perfil e a taxa do receptor.");
            var data=await File.ReadAllBytesAsync(file,cancellation);
            response.Headers["X-IQ-Time"]=started.ToString("O",CultureInfo.InvariantCulture);
            response.Headers["X-IQ-Engine"]="rx_sdr";
            return Results.File(data,"application/octet-stream");
        }
        finally{File.Delete(file);}
    });
});
app.MapPost("/api/soapy/count",async(string driver,CancellationToken cancellation)=>await Run(async()=>{
    if(driver is not ("rtlsdr" or "airspy" or "lime" or "rf95test"))return Results.BadRequest(new{error="Perfil desconhecido."});
    await using var reservation=await tools.Reserve(cancellation,false);
    var result=await tools.Run("soapy-receive",[driver,"--count"],TimeSpan.FromSeconds(8),cancellation);
    if(!int.TryParse(result.Output.Trim(),NumberStyles.None,CultureInfo.InvariantCulture,out var count))
        throw new InvalidOperationException("Contagem de receptores inválida.");
    return Results.Ok(new{driver,count});
}));
app.MapPost("/api/soapy/profile",async(string driver,CancellationToken cancellation)=>await Run(async()=>{
    if(driver is not ("rtlsdr" or "airspy" or "lime" or "rf95test"))return Results.BadRequest(new{error="Perfil desconhecido."});
    var result=await tools.Run("soapy-receive",[driver,"--check"],TimeSpan.FromSeconds(8),cancellation);
    return Results.Ok(new{driver,registration=result.Output.Trim()});
}));
app.MapPost("/api/soapy/front",async(string driver,bool? ranges,CancellationToken cancellation)=>await Run(async()=>{
    if(driver is not ("rtlsdr" or "airspy" or "lime" or "rf95test"))return Results.BadRequest(new{error="Perfil desconhecido."});
    await using var reservation=await tools.Reserve(cancellation,false);
    var result=await tools.Run("soapy-receive",[driver,ranges==true?"--ranges":"--front"],TimeSpan.FromSeconds(8),cancellation);
    return Results.Ok(new{driver,utc=DateTimeOffset.UtcNow,readings=result.Output});
}));
app.MapPost("/api/rtl-tcp/capture", async (RtlTcpCapture request, HttpResponse response, CancellationToken cancellation) =>
{
    if(!RtlTcpReceiver.IsSupported(request))
        return Results.BadRequest(new { error="Revise a porta, a faixa de 24 a 1.766 MHz, a taxa e a duração." });
    if(!await rtlTcpJob.WaitAsync(0,cancellation))
        return Results.Conflict(new { error="O receptor rtl_tcp já tem uma captura em andamento." });
    try
    {
        return await Run(async () =>
        {
            var sample=await RtlTcpReceiver.Capture(request,cancellation);
            response.Headers["X-IQ-Rate"]=Number(request.Rate);
            response.Headers["X-IQ-Frequency"]=Number(request.Frequency);
            response.Headers["X-IQ-Time"]=sample.ReadAt.ToString("O",CultureInfo.InvariantCulture);
            response.Headers["X-RTL-Tuner"]=Number(sample.Tuner);
            response.Headers["X-RTL-Gain-Steps"]=Number(sample.GainSteps);
            return Results.File(sample.IQ,"application/octet-stream");
        });
    }
    finally { rtlTcpJob.Release(); }
});
RtlDial? rtlDial=null;
app.MapPost("/api/rtl-tcp/tune", (RtlTune change) =>
{
    var dial=Volatile.Read(ref rtlDial);
    if(dial==null||dial.Session!=change.Session)
        return Results.Conflict(new {error="Sessão RTL encerrada."});
    if(change.Frequency is <24_000_000 or >1_766_000_000)
        return Results.BadRequest(new {error="Use de 24 a 1766 MHz."});
    dial.Target=change.Frequency;
    return Results.Ok();
});
app.MapPost("/api/rtl-tcp/listen", async (RtlTcpCapture request,HttpResponse response,CancellationToken cancellation) =>
{
    if(!RtlTcpReceiver.IsSupported(request))
        return Results.BadRequest(new {error="Revise a porta, a faixa de 24 a 1.766 MHz e a taxa."});
    if(!await rtlTcpJob.WaitAsync(0,cancellation))
        return Results.Conflict(new {error="O receptor rtl_tcp já está em uso."});
    try
    {
        return await Run(async () =>
        {
            response.ContentType="application/octet-stream";
            var dial=response.HttpContext.Request.Query["frames"]=="1"?new RtlDial(request.Frequency):null;
            Volatile.Write(ref rtlDial,dial);
            if(dial!=null)response.Headers["X-RTL-Session"]=dial.Session.ToString();
            await RtlTcpReceiver.Listen(request,header=>
            {
                response.Headers["X-IQ-Rate"]=Number(request.Rate);
                response.Headers["X-IQ-Frequency"]=Number(request.Frequency);
                response.Headers["X-IQ-Time"]=header.ReadAt.ToString("O",CultureInfo.InvariantCulture);
                response.Headers["X-RTL-Tuner"]=Number(header.Tuner);
                response.Headers["X-RTL-Gain-Steps"]=Number(header.GainSteps);
                return Task.CompletedTask;
            },async (samples,deadline)=>
            {
                await response.Body.WriteAsync(samples,deadline);
                await response.Body.FlushAsync(deadline);
            },cancellation,dial);
            return Results.Empty;
        },response);
    }
    finally{Volatile.Write(ref rtlDial,null);rtlTcpJob.Release();}
});

app.MapPost("/api/pluto/capture", async (PlutoRequest request, HttpResponse response, CancellationToken cancellation) =>
{
    if (request.Frequency is < 70_000_000 or > 6_000_000_000 ||
        request.SampleRate is not (2_400_000 or 3_200_000 or 4_000_000) ||
        request.Milliseconds is < 25 or > 500 || !ValidPlutoGain(request.GainMode, request.GainDb))
        return Results.BadRequest(new { error = "Parâmetros de recepção Pluto inválidos." });
    return await Run(async () =>
    {
        await using var reservation = await tools.Reserve(cancellation);
        var (converted,rate,frequency)=await CapturePluto(request,cancellation);
        response.Headers["X-IQ-Rate"]=Number(rate);
        response.Headers["X-IQ-Frequency"]=Number(frequency);
        return Results.File(converted, "application/octet-stream");
    });
});

app.MapPost("/api/pluto/listen", async (PlutoListen request, HttpResponse response, CancellationToken cancellation) =>
{
    if (request.Frequency is < 70_000_000 or > 6_000_000_000 || request.SampleRate is not (2_400_000 or 3_200_000 or 4_000_000) ||
        !ValidPlutoGain(request.GainMode, request.GainDb))
        return Results.BadRequest(new { error = "Parâmetros de escuta Pluto inválidos." });
    return await Run(async () =>
    {
        await using var reservation = await tools.Reserve(cancellation, receiver: ReceiverFamily.Pluto);
        var (rate, frequency) = await ConfigurePluto(request.Frequency, request.SampleRate, request.GainMode, request.GainDb, cancellation);
        response.ContentType = "application/octet-stream";
        response.Headers["X-IQ-Rate"] = Number(rate);
        response.Headers["X-IQ-Frequency"] = Number(frequency);
        await StreamPlutoCi8(null, async (data,deadline) =>
        {
            await response.Body.WriteAsync(data,deadline);
            await response.Body.FlushAsync(deadline);
        }, cancellation);
        return Results.Empty;
    }, response,message=>RecordReceiveFault(request.Session,message));
});

app.MapPost("/api/hackrf/listen", async (HackRfListen request, HttpResponse response, CancellationToken cancellation) =>
{
    if (request.Frequency is < 1_000_000 or > 6_000_000_000 ||
        request.SampleRate is not (8_000_000 or 10_000_000 or 16_000_000 or 20_000_000) ||
        !ValidGain(request.Lna, request.Vga)||!ValidHackRfSerial(request.Serial))
        return Results.BadRequest(new { error = "Parâmetros de escuta HackRF inválidos." });
    return await Run(async () =>
    {
        await using var reservation = await tools.Reserve(cancellation, receiver: ReceiverFamily.HackRf);
        var observe=request.Diagnostics&&request.Session is not null;
        long hostBytesRead=0;
        if(request.Session is Guid sessionId)hackRfDiagnostics.Begin(sessionId);
        response.ContentType = "application/octet-stream";
        response.Headers["X-IQ-Rate"] = Number(request.SampleRate);
        response.Headers["X-IQ-Frequency"] = Number(request.Frequency);
        response.Headers["X-RF95-Receiver-Route"]=n100 is null?"local-usb":"n100-ssh";
        await tools.StreamHackRf(
            [..HackRfSerialArguments(request.Serial),"-f", Number(request.Frequency), "-s", Number(request.SampleRate),
             "-l", Number(request.Lna), "-g", Number(request.Vga), ..(observe?new[]{"-B"}:Array.Empty<string>())],
            async (source, progress, deadline) =>
            {
                var buffer = new byte[131072];
                int count;
                while ((count = await source.ReadAsync(buffer, deadline)) > 0)
                {
                    Interlocked.Add(ref hostBytesRead,count);
                    progress();
                    await response.Body.WriteAsync(buffer.AsMemory(0, count), deadline);
                }
            }, TimeSpan.FromSeconds(12), cancellation,observe?line=>hackRfDiagnostics.Record(request.Session!.Value,line,Interlocked.Read(ref hostBytesRead)):null);
        return Results.Empty;
    }, response,message=>RecordReceiveFault(request.Session,message));
});

app.MapPost("/api/sweep", async (SweepRequest request, CancellationToken cancellation) =>
{
    if (request.Start is < 1 or >= 6000 || request.End <= request.Start || request.End > 6000 ||
        request.Resolution is < 2445 or > 5000000 || !ValidGain(request.Lna, request.Vga)||!ValidHackRfSerial(request.Serial))
        return Results.BadRequest(new { error = "Intervalo, resolução ou ganho fora das opções suportadas." });

    return await Run(async () =>
    {
        var resolution = Math.Max(request.Resolution, (int)Math.Ceiling((request.End - request.Start) * 1_000_000d / 8192));
        var range = FormattableString.Invariant($"{request.Start}:{request.End}");
        var result = await tools.Hardware("hackrf_sweep",
            [..HackRfSerialArguments(request.Serial),"-f", range, "-w", Number(resolution), "-l", Number(request.Lna), "-g", Number(request.Vga), "-1"],
            TimeSpan.FromSeconds(25), cancellation);
        var sweep = SweepCsv.Parse(result.Output, request.Start * 1_000_000d, request.End * 1_000_000d, columns);
        if (sweep.Values.All(value => value is null))
            throw new InvalidOperationException("O HackRF retornou uma varredura sem pontos válidos.");
        return Results.Ok(new { sweep.Values, sweep.CentersHz, sweep.WidthsHz, sweep.Covered,
            resolution, start = request.Start, end = request.End });
    });
});

app.MapPost("/api/capture", async (CaptureRequest request,HttpResponse response,CancellationToken cancellation) =>
{
    if (request.Frequency is < 1_000_000 or > 6_000_000_000 ||
        request.SampleRate is not (8_000_000 or 10_000_000 or 16_000_000 or 20_000_000) ||
        request.Milliseconds is < 25 or > 400 || !ValidGain(request.Lna, request.Vga)||!ValidHackRfSerial(request.Serial))
        return Results.BadRequest(new { error = "Parâmetros de captura inválidos." });

    return await Run(async () =>
    {
        await using var reservation=await tools.Reserve(cancellation);
        var data=await CaptureHackRf(request,cancellation);
        response.Headers["X-RF95-Receiver-Route"]=n100 is null?"local-usb":"n100-ssh";
        response.Headers["X-IQ-Expected-Pairs"]=Number((long)request.SampleRate*request.Milliseconds/1000);
        return Results.File(data,"application/octet-stream");
    });
});

app.MapPost("/api/dual-capture",async (DualCaptureRequest request,CancellationToken cancellation)=>
{
    if(request.Frequency is <70_000_000 or >6_000_000_000||request.Milliseconds is <25 or >400||
        request.HackRfRate is not (8_000_000 or 10_000_000 or 16_000_000 or 20_000_000)||
        request.PlutoRate is not (2_400_000 or 3_200_000 or 4_000_000)||
        request.Serial is null||!ValidHackRfSerial(request.Serial)||!ValidGain(request.Lna,request.Vga)||
        !ValidPlutoGain(request.PlutoGainMode,request.PlutoGainDb))
        return Results.BadRequest(new {error="Confira a frequência compartilhada, taxas RX e serial do HackRF."});
    return await Run(async ()=>
    {
        await using var reservation=await tools.Reserve(cancellation,wait:false);
        var (rate,frequency)=await ConfigurePluto(request.Frequency,request.PlutoRate,request.PlutoGainMode,request.PlutoGainDb,cancellation);
        var hackRfRequest=new CaptureRequest(request.Frequency,request.HackRfRate,request.Milliseconds,request.Lna,request.Vga,request.Serial);
        var plutoPairs=(int)((long)rate*request.Milliseconds/1000);
        var hackRfPairs=(long)request.HackRfRate*request.Milliseconds/1000;
        using var sibling=CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        DualCaptureClip? first=null,second=null;
        async Task<DualCaptureClip> Read(string name,string? serial,int actualRate,long actualFrequency,long pairs,
            Func<CancellationToken,Task<byte[]>> read)
        {
            try{
                var launchTick=Stopwatch.GetTimestamp();
                var launchUtc=DateTimeOffset.UtcNow;
                var data=await read(sibling.Token);
                if(data.LongLength!=pairs*2)throw new IOException($"Captura {name} incompleta: {data.LongLength/2} de {pairs} pares.");
                return new DualCaptureClip(name,serial,actualRate,actualFrequency,pairs,launchTick,launchUtc,DateTimeOffset.UtcNow,data);
            }
            catch(OperationCanceledException){throw;}
            catch{await sibling.CancelAsync();throw;}
        }
        var hackRf=Read("HackRF",request.Serial,request.HackRfRate,request.Frequency,hackRfPairs,
            deadline=>CaptureHackRf(hackRfRequest,deadline));
        var pluto=Read("Pluto",null,rate,frequency,plutoPairs,deadline=>ReadConfiguredPluto(plutoPairs,deadline,262144));
        try{
            await Task.WhenAll(hackRf,pluto);
            first=hackRf.Result;
            second=pluto.Result;
        }
        catch{
            cancellation.ThrowIfCancellationRequested();
            if(hackRf.Exception?.InnerException is { } left)throw left;
            if(pluto.Exception?.InnerException is { } right)throw right;
            throw;
        }
        var pair=Guid.NewGuid();
        using var output=new MemoryStream();
        using(var zip=new ZipArchive(output,ZipArchiveMode.Create,true))
        {
            var captures=new[]{first,second}.Select(clip=>{
                var stem=clip.Name.ToLowerInvariant();
                using(var data=zip.CreateEntry(stem+".sigmf-data",CompressionLevel.NoCompression).Open())
                    data.Write(clip.Data);
                using(var meta=zip.CreateEntry(stem+".sigmf-meta").Open())
                    JsonSerializer.Serialize(meta,new {
                        global=new Dictionary<string,object>{{"core:datatype","ci8"},{"core:version","1.0.0"},
                            {"core:sample_rate",clip.Rate},{"core:hw",clip.Name}},
                        captures=new[]{new Dictionary<string,object>{{"core:sample_start",0},{"core:frequency",clip.Frequency}}},
                        annotations=Array.Empty<object>()},archiveJson);
                return new {clip.Name,clip.Serial,clip.Rate,clip.Frequency,clip.Pairs,clip.LaunchUtc,clip.FinishedUtc,
                    dataFile=stem+".sigmf-data",metadataFile=stem+".sigmf-meta",sha256=Convert.ToHexString(SHA256.HashData(clip.Data))};
            }).ToArray();
            using var manifest=zip.CreateEntry("sessao.json").Open();
            JsonSerializer.Serialize(manifest,new {id=pair,version=release,request,clock="host-command",
                sampleSynchronizationVerified=false,launchDifferenceMilliseconds=Stopwatch.GetElapsedTime(first.LaunchTick,second.LaunchTick).TotalMilliseconds,
                captures},archiveJson);
        }
        return Results.File(output.ToArray(),"application/zip",$"dois-receptores-{pair:N}.zip");
    });
});

app.MapPost("/api/dual-capture/replay",async(HttpRequest request,CancellationToken cancellation)=>
{
    if(request.ContentLength is not (>=22 and <=DualCaptureReplay.MaximumBytes))
        return Results.BadRequest(new {error="Escolha um ZIP pareado de até 21 MB."});
    if(request.HttpContext.Features.Get<IHttpMaxRequestBodySizeFeature>() is {IsReadOnly:false} limit)
        limit.MaxRequestBodySize=DualCaptureReplay.MaximumBytes;
    try{return Results.Ok(await DualCaptureReplay.Read(request.Body,cancellation));}
    catch(Exception error) when(error is InvalidDataException or EndOfStreamException)
    {return Results.BadRequest(new {error=error.Message});}
    catch(Exception error) when(error is JsonException or KeyNotFoundException or InvalidOperationException or FormatException)
    {return Results.BadRequest(new {error="Manifesto ou campos SigMF inválidos no ZIP."});}
});

foreach (var kind in new[] { "sensors", "ais" })
{
    app.MapPost("/api/decode/"+kind, async (HttpRequest request, CancellationToken cancellation) =>
    {
        if (!long.TryParse(request.Query["frequency"], out var frequency) ||
            !int.TryParse(request.Query["rate"], out var rate))
            return Results.BadRequest(new { error = "Arquivo ou metadados I/Q inválidos." });
        var profile = request.Query["profile"].FirstOrDefault() ?? "auto";
        if (kind == "sensors" ? !RadioDecoders.SupportsSensorProfile(profile) : profile != "auto")
            return Results.BadRequest(new { error = "Perfil incompatível com o decodificador." });
        var problem = RadioDecoders.Validate(kind, frequency, rate, request.ContentLength);
        if (problem != null) return Results.BadRequest(new { error = problem });
        return await Run(async () =>
            Results.Ok(await decoders.Decode(kind, request.Body, frequency, rate, cancellation, profile)));
    });
}

app.MapGet("/api/jobs", (HttpResponse response) =>
{
    response.Headers["X-RF95-Queue-Interrupted"]=Number(decodeQueue.InterruptedWrites);
    response.Headers["X-RF95-Queue-Unreadable"]=Number(decodeQueue.UnreadableEntries);
    return Results.Ok(decodeQueue.List().Select(WithArchiveRecovery));
});
app.MapGet("/api/rotor",()=>Results.Ok(new {session=rotorPass.Status}));
app.MapPost("/api/rotor/arm",(RotorPassRequest request)=>
{
    try{return Results.Ok(rotorPass.Start(request));}
    catch(ArgumentException error){return Results.BadRequest(new {error=error.Message});}
    catch(InvalidOperationException error){return Results.Conflict(new {error=error.Message});}
});
app.MapPost("/api/rotor/{id:guid}/renew",(Guid id)=>
    rotorPass.Renew(id)?Results.NoContent():Results.Conflict(new {error="A autorização do rotador já terminou."}));
app.MapPost("/api/rotor/stop",()=>Results.Ok(new {session=rotorPass.Stop()}));
app.MapGet("/api/rotor/{id:guid}/feedback",(Guid id)=>
    rotorPass.Feedback(id) is { } csv?Results.Text(csv,"text/csv",Encoding.UTF8):Results.NotFound());
app.UseWebSockets();
app.MapGet("/stream/aviation/{mode}",(HttpContext context,string mode)=>AviationStream.Handle(context,mode,token));
app.MapPost("/api/decode/aviation/{mode}",async (string mode,HttpRequest request,CancellationToken cancellation) =>
{
    if(!long.TryParse(request.Query["center"],out var center)||!long.TryParse(request.Query["channel"],out var channel)||
        !int.TryParse(request.Query["rate"],out var rate)||request.ContentLength is not long length||
        !AviationFileDecoder.Accepts(mode,center,channel,rate,length))
        return Results.BadRequest(new {error="Escolha um trecho I/Q HFDL, VDL2 ou UAT com frequência, taxa e tamanho compatíveis."});
    if(!await aviationFileJob.WaitAsync(0,cancellation))
        return Results.Conflict(new {error="Já há um arquivo de aviação em análise."});
    try
    {
        return await Run(async ()=>Results.Ok(await aviationDecoder.Decode(mode,center,channel,rate,request.Body,length,cancellation)));
    }
    finally{aviationFileJob.Release();}
});
app.MapGet("/api/jobs/{id:guid}", (Guid id) =>
    decodeQueue.Find(id) is { } job ? Results.Ok(WithArchiveRecovery(job)) : Results.NotFound(new { error = "Tarefa não encontrada." }));
app.MapPost("/api/jobs/{id:guid}/recover-archive", (Guid id,CancellationToken cancellation)=>Run(async ()=>
{
    var job=decodeQueue.Find(id);
    if(job is null||WithArchiveRecovery(job).ArchiveRecovery is null)
        return Results.NotFound(new {error="Esta tarefa não tem captura curta aguardando recuperação."});
    await archiveWrites.WaitAsync(cancellation);
    try{return Results.Ok(await scheduledArchive.Recover(id,EnsureArchiveRoom,cancellation));}
    finally{archiveWrites.Release();}
}));
DecodeJob WithArchiveRecovery(DecodeJob job)=>job.Kind=="receive"&&job.Receiver?.SegmentSeconds is null&&
    job.State is "failed" or "cancelled"&&scheduledArchive.Pending(job.Id)
        ?job with {ArchiveRecovery=scheduledArchive.Published(job.Id)?"recovered":"pending"}:job;
app.MapPost("/api/jobs/receive", (ScheduleRequest request) =>
    Run(() =>
    {
        var receiver=request.Receiver;
        if(receiver is null||!ValidScheduledRx(receiver)||request.Due is not DateTimeOffset due||
            due<DateTimeOffset.UtcNow.AddSeconds(-5)||receiver.Deadline<=due)
            return Task.FromResult(Results.BadRequest(new {error="Revise a fonte, a sintonia, a duração e o horário."}));
        if(receiver.SegmentSeconds is int seconds&&receiver.Deadline is DateTimeOffset cutoff&&due.AddSeconds(seconds)>cutoff)
            return Task.FromResult(Results.BadRequest(new {error="A gravação não cabe entre o início pedido e o encerramento da passagem."}));
        if(receiver.Antenna?.Length>45)receiver=receiver with {Antenna=receiver.Antenna[..45]};
        if(receiver.Label?.Length>80)receiver=receiver with {Label=receiver.Label[..80]};
        return Task.FromResult(Results.Ok(decodeQueue.Add(Guid.Empty,"receive",due,receiver.Frequency,receiver:receiver)));
    }));
app.MapPost("/api/jobs", (QueueRequest request) =>
    Run(() =>
    {
        if(!Guid.TryParse(request.CaptureId,out var captureId))
            return Task.FromResult(Results.BadRequest(new { error = "Identificador de captura inválido." }));
        var capture = FindArchive(captureId);
        if (capture is null) return Task.FromResult(Results.NotFound(new { error = "Guarde a captura no Arquivo antes de agendar." }));
        if(request.ParentJobId is Guid parent)
        {
            var prior=decodeQueue.Find(parent);
            var sameCapture=prior?.CaptureId==captureId||
                (prior?.Kind=="receive"&&prior.Result is JsonElement result&&
                 result.TryGetProperty("captureId",out var linked)&&linked.ValueKind==JsonValueKind.String&&
                 linked.TryGetGuid(out var linkedId)&&linkedId==captureId);
            if(!sameCapture)return Task.FromResult(Results.BadRequest(new {error="A tarefa de origem não usa esta captura."}));
        }
        var problem = QueueProblem(request.Kind, request.Pipeline, capture);
        if (problem != null) return Task.FromResult(Results.BadRequest(new { error = problem }));
        return Task.FromResult(Results.Ok(decodeQueue.Add(captureId, request.Kind, request.Due, capture.Frequency,
            request.Kind=="satellite"?request.Pipeline:null,parentJobId:request.ParentJobId)));
    }));
app.MapPost("/api/jobs/{id:guid}/cancel", (Guid id) =>
    Run(() => Task.FromResult(decodeQueue.Cancel(id) ? Results.Ok() :
        Results.Conflict(new { error = "A tarefa não está pendente nem em execução." }))));
app.MapPost("/api/jobs/{id:guid}/retry", (Guid id) => Run(() =>
{
    var original=decodeQueue.Find(id);
    if(original is null)return Task.FromResult(Results.NotFound(new {error="Tarefa não encontrada."}));
    if(original.Kind=="receive"||original.State is not ("failed" or "cancelled" or "conflict"))
        return Task.FromResult(Results.Conflict(new {error="Só tarefas offline canceladas ou com falha podem ser repetidas."}));
    var capture=FindArchive(original.CaptureId);
    if(capture is null)return Task.FromResult(Results.NotFound(new {error="A captura original não está disponível no Arquivo."}));
    var problem=QueueProblem(original.Kind,original.Pipeline,capture);
    if(problem is not null)return Task.FromResult(Results.BadRequest(new {error=problem}));
    var retry=decodeQueue.RetryOffline(id);
    return Task.FromResult(retry is not null?Results.Ok(retry):Results.Conflict(new {error="Não foi possível repetir esta tarefa offline."}));
}));

app.MapPost("/api/decode/satellite/{pipeline}", async (string pipeline, HttpRequest request, CancellationToken cancellation) =>
{
    var format=request.Query["format"].FirstOrDefault()??"cs8";
    var bytesPerPair=format switch {"cs8"=>2,"cs16"=>4,"cf32"=>8,_=>0};
    if(bytesPerPair==0 || format!="cs8"&&request.Query.ContainsKey("archiveId"))
        return Results.BadRequest(new {error="Formato I/Q inválido para essa origem."});
    if (!SatDumpDecoder.SupportsPipeline(pipeline)||!int.TryParse(request.Query["rate"],out var rate)||
        !SatDumpDecoder.ValidCapture(pipeline,rate,request.ContentLength,archiveBytes,bytesPerPair))
        return Results.BadRequest(new { error = "Pipeline ou arquivo I/Q fora das opções aceitas." });
    var channelOffset=0;
    if(request.Query.TryGetValue("offsetHz",out var requestedOffset)&&
        (requestedOffset.Count!=1||!int.TryParse(requestedOffset[0],out channelOffset)||2L*Math.Abs((long)channelOffset)>=rate))
        return Results.BadRequest(new {error="O desvio do canal precisa estar dentro da janela de I/Q."});
    var bodyLimit=request.HttpContext.Features.Get<IHttpMaxRequestBodySizeFeature>();
    if(bodyLimit is {IsReadOnly:false})bodyLimit.MaxRequestBodySize=archiveBytes;
    if (!await satelliteJob.WaitAsync(0, cancellation))
        return Results.Conflict(new { error = "O SatDump já está processando uma captura." });

    try
    {
        var query=request.Query;
        var origin=new SatelliteOrigin(query["source"].FirstOrDefault(),
            DateTimeOffset.TryParse(query["time"],out var utc)?utc.ToUniversalTime():null,
            long.TryParse(query["frequency"],out var hz)?hz:null,rate,
            Guid.TryParse(query["archiveId"],out var archiveId)?archiveId.ToString("N"):null,
            long.TryParse(query["firstSample"],out var first)&&first>=0?first:null,request.ContentLength!.Value/bytesPerPair,format,channelOffset);
        return await Run(async () => Results.Ok(await satDump.Decode(pipeline,request.Body,rate,Guid.NewGuid(),cancellation,origin)));
    }
    catch(InvalidDataException error) { return Results.BadRequest(new { error=error.Message }); }
    finally { satelliteJob.Release(); }
});

app.MapPost("/api/decode/meteor-lrpt-cadu/{pipeline}",async (string pipeline,HttpRequest request,CancellationToken cancellation) =>
{
    var name=Path.GetFileName(request.Query["name"].FirstOrDefault());
    if(pipeline is not ("meteor_m2_lrpt" or "meteor_m2-x_lrpt")||string.IsNullOrWhiteSpace(name)||name.Length>240||
       request.ContentLength is not (>= SatDumpDecoder.CaduFrameSize and <= SatDumpDecoder.MaximumCaduBytes)||
       request.ContentLength%SatDumpDecoder.CaduFrameSize!=0)
        return Results.BadRequest(new {error="Escolha um perfil LRPT e um arquivo de quadros CADU inteiros de 1.024 bytes, até 16 MiB."});
    if(!await satelliteJob.WaitAsync(0,cancellation))
        return Results.Conflict(new {error="O SatDump já está processando uma captura."});
    try
    {
        return await Run(async () =>
        {
            try { return Results.Ok(await satDump.DecodeCadu(pipeline,request.Body,name,cancellation)); }
            catch(InvalidDataException e) { return Results.BadRequest(new {error=e.Message}); }
        });
    }
    finally { satelliteJob.Release(); }
});

app.MapPost("/api/decode/meteor-lrpt-soft/{pipeline}",async (string pipeline,HttpRequest request,CancellationToken cancellation) =>
{
    var name=Path.GetFileName(request.Query["name"].FirstOrDefault());
    if(pipeline is not ("meteor_m2-x_lrpt" or "meteor_m2-x_lrpt_80k")||string.IsNullOrWhiteSpace(name)||name.Length>240||
       request.ContentLength is not (>= SatDumpDecoder.MinimumSoftBytes and <= SatDumpDecoder.MaximumSoftBytes)||
       request.ContentLength%2!=0)
        return Results.BadRequest(new {error="Escolha LRPT de 72 ou 80 ksym/s e um arquivo de pares de decisões suaves entre 16 KiB e 72 MB."});
    var bodyLimit=request.HttpContext.Features.Get<IHttpMaxRequestBodySizeFeature>();
    if(bodyLimit is {IsReadOnly:false})bodyLimit.MaxRequestBodySize=SatDumpDecoder.MaximumSoftBytes;
    if(!await satelliteJob.WaitAsync(0,cancellation))
        return Results.Conflict(new {error="O SatDump já está processando uma captura."});
    try
    {
        return await Run(async () =>
        {
            try { return Results.Ok(await satDump.DecodeSoft(pipeline,request.Body,name,cancellation)); }
            catch(InvalidDataException e) { return Results.BadRequest(new {error=e.Message}); }
        });
    }
    finally { satelliteJob.Release(); }
});

app.MapPost("/api/decode/weak/{mode}",async (string mode,HttpRequest request,CancellationToken cancellation) =>
{
    if(request.ContentLength is not long length||!WeakSignalAudio.Accepts(mode,length))
        return Results.BadRequest(new {error=mode=="WSPR"?"Envie um WAV WSPR de até 3 MB.":"Escolha um modo de sinais fracos e envie um WAV dentro do limite indicado."});
    if(!await weakSignalJob.WaitAsync(0,cancellation))return Results.Conflict(new {error="O decodificador está ocupado."});
    try
    {
        return await Run(async ()=>Results.Ok(await WeakSignalAudio.Decode(tools,mode,request.Body,(int)length,cancellation)));
    }
    finally{weakSignalJob.Release();}
});

app.MapPost("/api/decode/dab-mp2",async (HttpRequest request,CancellationToken cancellation)=>
{
    if(request.ContentLength is not long size||size is <8 or >4194304)
        return Results.BadRequest(new {error="Fluxo MPEG fora do limite de 4 MiB."});
    var data=new byte[(int)size];await request.Body.ReadExactlyAsync(data,cancellation);
    try{return Results.File(DabLayerTwo.Decode(data),"audio/wav");}
    catch(InvalidDataException e){return Results.BadRequest(new {error=e.Message});}
    catch(Exception e) when(e is DllNotFoundException or BadImageFormatException or EntryPointNotFoundException){
        return Results.Json(new {error="O codec mpg123 do portátil está ausente ou incompatível."},statusCode:503);
    }
});
var hritGallery=new HritGallery(Path.Combine(products,"hrit"));
app.MapGet("/api/gqrx/channel",(CancellationToken cancellation)=>ReadRigChannel(false,cancellation));
app.MapGet("/api/sdrpp/channel",(CancellationToken cancellation)=>ReadRigChannel(true,cancellation));
async Task<IResult> ReadRigChannel(bool sdrpp,CancellationToken cancellation)
{
    try{return Results.Ok(await RigChannel.Read(sdrpp,cancellation));}
    catch(InvalidDataException e){return Results.BadRequest(new {error=e.Message});}
    catch(Exception e) when(e is IOException or SocketException or OperationCanceledException)
    {
        string receiver=sdrpp?"SDR++":"Gqrx";
        int port=sdrpp?4532:7356;
        return Results.Json(new {error=$"{receiver} local indisponível ou leitura interrompida em 127.0.0.1:{port}."},statusCode:503);
    }
}
app.MapGet("/api/hrit",()=>Results.Ok(hritGallery.List()));
app.MapGet("/api/hrit/{id:guid}/infrared",(Guid id,int column,int row)=>
{
    if(!File.Exists(hritGallery.Original(id)))return Results.NotFound();
    try{return Results.Ok(hritGallery.InfraredSample(id,column,row));}
    catch(InvalidDataException e){return Results.BadRequest(new {error=e.Message});}
});
app.MapGet("/api/hrit/{id:guid}/abi-pixel",(Guid id,int column,int row)=>
{
    if(!File.Exists(hritGallery.Original(id)))return Results.NotFound();
    try{return Results.Ok(hritGallery.ExpandedAbiSample(id,column,row));}
    catch(InvalidDataException e){return Results.BadRequest(new {error=e.Message});}
});
app.MapGet("/api/hrit/{id:guid}/abi-grid",(Guid id)=>
{
    if(!File.Exists(hritGallery.Original(id)))return Results.NotFound();
    try{return Results.Ok(hritGallery.AbiGrid(id));}
    catch(InvalidDataException e){return Results.BadRequest(new {error=e.Message});}
});
app.MapGet("/api/hrit/{id:guid}/times",(Guid id)=>
{
    if(!File.Exists(hritGallery.Original(id)))return Results.NotFound();
    try{return Results.Ok(hritGallery.AcquisitionTimes(id));}
    catch(InvalidDataException e){return Results.BadRequest(new {error=e.Message});}
});
app.MapGet("/api/hrit/{id:guid}/mosaic",(Guid id)=>
{
    try
    {
        var result=hritGallery.Mosaic(id);
        return Results.File(result.Image,"image/bmp",result.Scene+".bmp");
    }
    catch(IOException e){return Results.BadRequest(new {error=e.Message});}
    catch(InvalidDataException e){return Results.BadRequest(new {error=e.Message});}
});
app.MapGet("/api/hrit/{id:guid}/goes-mosaic",(Guid id,HttpResponse response)=>
{
    try
    {
        var scene=hritGallery.GoesMosaic(id);
        if(scene.Grid!=null)
            response.Headers["X-RF95-ABI-Grid"]=System.Text.Json.JsonSerializer.Serialize(
                new {scene.Width,scene.Height,scene.Grid},new System.Text.Json.JsonSerializerOptions(System.Text.Json.JsonSerializerDefaults.Web));
        return Results.File(scene.Image,"image/bmp",scene.Scene+".bmp");
    }
    catch(Exception e) when(e is IOException or InvalidDataException){return Results.BadRequest(new {error=e.Message});}
});
app.MapGet("/api/hrit/{id:guid}",(Guid id)=>File.Exists(hritGallery.Image(id))
    ? Results.File(hritGallery.Image(id),"image/bmp") : Results.NotFound());
app.MapGet("/api/hrit/{id:guid}/pixels",(Guid id)=>File.Exists(hritGallery.Decoded(id))
    ? Results.File(hritGallery.Decoded(id),"application/octet-stream") : Results.NotFound());
app.MapGet("/api/hrit/{id:guid}/original",(Guid id)=>File.Exists(hritGallery.Original(id))
    ? Results.File(hritGallery.Original(id),"application/octet-stream") : Results.NotFound());
app.MapPost("/api/weather/emwin/iq",async (HttpRequest request,CancellationToken cancellation)=>
{
    if(!int.TryParse(request.Query["rate"],out var rate)||rate is <1854000 or >20000000||
        request.ContentLength is not long length||length<2||length>archiveBytes||length%2!=0)
        return Results.BadRequest(new {error="Use I/Q CI8 de 1,854 a 20 MS/s dentro do limite do Arquivo."});
    if(request.HttpContext.Features.Get<IHttpMaxRequestBodySizeFeature>() is {IsReadOnly:false} limit)
        limit.MaxRequestBodySize=archiveBytes;
    var scratch=Directory.CreateTempSubdirectory("rf95-goes-");
    try{
        var input=Path.Combine(scratch.FullName,"input.cs8");
        var output=Directory.CreateDirectory(Path.Combine(scratch.FullName,"frames"));
        await using(var file=File.Create(input))await request.Body.CopyToAsync(file,cancellation);
        await tools.Run("satdump-goes",["rf95_goes_cadu","baseband",input,output.FullName,"--samplerate",
            rate.ToString(System.Globalization.CultureInfo.InvariantCulture),"--baseband_format","cs8","--dc_block"],TimeSpan.FromSeconds(120),cancellation);
        var frames=output.EnumerateFiles("*.cadu").SingleOrDefault();
        if(frames==null||frames.Length==0)return Results.UnprocessableEntity(new {error="Nenhum quadro CADU recuperado do I/Q GOES."});
        if(frames.Length%1024!=0||frames.Length>33554432)throw new InvalidDataException("Saída CADU incompleta ou grande demais.");
        return Results.File(await File.ReadAllBytesAsync(frames.FullName,cancellation),"application/octet-stream");
    }finally{scratch.Delete(true);}
});
app.MapPost("/api/weather/emwin",async (HttpRequest request,CancellationToken cancellation)=>
{
    var source=request.Query["source"].ToString();
    if(source.Length is 0 or >255||request.ContentLength is not long length||length is <30 or >4194304)
        return Results.BadRequest(new {error="Escolha um produto EMWIN de até 4 MiB."});
    var data=new byte[(int)length];
    await request.Body.ReadExactlyAsync(data,cancellation);
    try{return Results.Ok(EmwinBulletin.Read(data,source));}
    catch(InvalidDataException e){return Results.BadRequest(new {error=e.Message});}
});
app.MapPost("/api/weather/goes/partial-navigation",async (HttpRequest request,int column,int row,CancellationToken cancellation)=>
{
    if(request.ContentLength!=48||column is <1 or >32768||row is <1 or >32768)
        return Results.BadRequest(new {error="Registro ou posição de navegação ABI incompatível."});
    var record=new byte[48];
    await request.Body.ReadExactlyAsync(record,cancellation);
    var location=GoesAbiNavigation.Locate(record,column,row);
    return location is null ? Results.Ok(new {status="unavailable"}) : Results.Ok(location);
});
app.MapPost("/api/weather/goes/partial-grid",async (HttpRequest request,int width,int height,CancellationToken cancellation)=>
{
    if(request.ContentLength!=48||width is <1 or >32768||height is <1 or >32768||(long)width*height>8_388_608)
        return Results.BadRequest(new {error="Registro ou dimensões da grade ABI incompatíveis."});
    var record=new byte[48];
    await request.Body.ReadExactlyAsync(record,cancellation);
    var grid=GoesAbiNavigation.ReadGrid(record);
    return grid!=null&&grid.Fits(width,height)?Results.Ok(new {width,height,grid}):
        Results.BadRequest(new {error="Grade de navegação ABI ausente ou fora dos limites."});
});
app.MapPost("/api/weather/goes/partial-rice",async (HttpRequest request,int width,int height,int flags,int block,CancellationToken cancellation)=>
{
    if(request.ContentLength is not long length||length is <9 or >16777216||width is <8 or >32768||height<2)
        return Results.BadRequest(new {error="Parâmetros do prefixo Rice incompatíveis."});
    var body=new byte[(int)length];
    await request.Body.ReadExactlyAsync(body,cancellation);
    int rows=System.Buffers.Binary.BinaryPrimitives.ReadInt32BigEndian(body);
    if(rows<1||rows>=height||(long)rows*width>8388608||4L+5L*rows>body.Length)
        return Results.BadRequest(new {error="O prefixo deve conter linhas verificadas de um segmento incompleto."});
    var lengths=new int[rows];
    for(int row=0;row<rows;row++)
        lengths[row]=System.Buffers.Binary.BinaryPrimitives.ReadInt32BigEndian(body.AsSpan(4+4*row));
    try
    {
        var pixels=GoesRice.Decode(body,4+4*rows,width,rows,flags,block,lengths);
        var header=System.Text.Encoding.ASCII.GetBytes($"P5\n{width} {rows}\n255\n");
        return Results.File([..header,..pixels],"image/x-portable-graymap");
    }
    catch(InvalidDataException e){return Results.BadRequest(new {error=e.Message});}
});
app.MapPost("/api/hrit",async (HttpRequest request,CancellationToken cancellation)=>
{
    string source=request.Query["source"].ToString();
    bool expandedAbi=request.Query["expandedAbiRaster"]=="1",riceInput=request.Query["rice"]=="1";
    if(expandedAbi&&riceInput)
        return Results.BadRequest(new {error="Tabela de pacotes Rice incompatível com raster já descomprimido."});
    if(source.Length is 0 or >255 || request.ContentLength is not long length || length is <25 or >16777216)
        return Results.BadRequest(new {error="Escolha um segmento LRIT/HRIT de até 16 MiB."});
    var data=new byte[(int)length];
    try
    {
        await request.Body.ReadExactlyAsync(data,cancellation);
        GoesOrigin? origin=null;
        if(request.Headers.TryGetValue("X-RF95-GOES-Origin",out var raw)){
            try{origin=JsonSerializer.Deserialize<GoesOrigin>(raw.ToString(),new JsonSerializerOptions(JsonSerializerDefaults.Web));}
            catch(JsonException){return Results.BadRequest(new {error="Origem GOES inválida."});}
            if(origin==null||origin.Vcid is <0 or >62||origin.Apid is <0 or >2046||origin.FirstOffset<0||origin.Packets<1||origin.FrameGaps<0||
                origin.Iq is {} iq&&(iq.Rate is <1854000 or >20000000||iq.Samples<=0||iq.FirstSample is null or <0))
                return Results.BadRequest(new {error="Origem GOES incompatível."});
        }
        int[]? rows=null;
        if(riceInput){
            int n=System.Buffers.Binary.BinaryPrimitives.ReadInt32BigEndian(data);
            if(n is <1 or >65535||4L+4L*n+25>data.Length)return Results.BadRequest(new {error="Tabela de pacotes Rice inválida."});
            rows=new int[n];
            for(int i=0;i<n;i++)rows[i]=System.Buffers.Binary.BinaryPrimitives.ReadInt32BigEndian(data.AsSpan(4+4*i));
            data=data[(4+4*n)..];
        }
        return Results.Ok(hritGallery.Import(data,source,origin,rows,expandedAbi));
    }
    catch(InvalidDataException e){return Results.BadRequest(new {error=e.Message});}
});
app.MapPost("/api/products/fci",async (HttpRequest request,CancellationToken cancellation) =>
{
    var name=Path.GetFileName(request.Query["name"].ToString());
    var channel=request.Query["channel"].ToString();
    if(request.ContentLength is not long length||length is <8 or >FciNetcdf.MaximumBytes||
        name.Length is <4 or >240||!name.EndsWith(".nc",StringComparison.OrdinalIgnoreCase)||!FciNetcdf.Supports(channel))
        return Results.BadRequest(new {error="Selecione um canal e um segmento NetCDF-4 FCI de até 96 MiB."});
    if(!await satelliteJob.WaitAsync(0,cancellation))return Results.Conflict(new {error="A galeria já está processando uma imagem."});
    try
    {
        if(request.HttpContext.Features.Get<IHttpMaxRequestBodySizeFeature>() is {IsReadOnly:false} limit)
            limit.MaxRequestBodySize=FciNetcdf.MaximumBytes;
        try{return await Run(async () => Results.Ok(await satDump.ImportFci(request.Body,length,name,channel,cancellation)));}
        catch(InvalidDataException error){return Results.BadRequest(new {error=error.Message});}
    }
    finally{satelliteJob.Release();}
});
app.MapGet("/api/products/gallery",()=>Results.Ok(satDump.Gallery()));
app.MapGet("/api/products/{job:guid}",(Guid job)=>satDump.ReadSaved(job,true) is {} item?Results.Ok(item):Results.NotFound());
app.MapGet("/api/products/{job:guid}/fci-counts",(Guid job)=>satDump.FciCounts(job) is {} counts
    ?Results.File(counts,"application/octet-stream","fci-contagens.u16le"):Results.NotFound());
app.MapGet("/api/products/{job:guid}/{index:int}", (Guid job, int index) =>
{
    var file=satDump.Product(job,index);
    return file is null?Results.NotFound():Results.File(file,"image/png");
});

var nrsc5Job = new SemaphoreSlim(1);
app.MapGet("/api/decode/nrsc5", () => Results.Ok(new { available = tools.Available("nrsc5") }));
app.MapPost("/api/decode/nrsc5/{program:int}", async (int program, HttpRequest request, CancellationToken cancellation) =>
{
    if (program is < 0 or > 7 || request.Query["rate"] != "1488375" ||
        request.ContentLength is not long length || length is < Nrsc5Receiver.MinimumBytes or > Nrsc5Receiver.MaximumBytes || length % 2 != 0)
        return Results.BadRequest(new { error = "Envie I/Q CU8 centrado a 1.488.375 S/s, de 1 a 12 segundos, para HD1 a HD8." });
    if (!tools.Available("nrsc5"))
        return Results.Json(new { error = "Motor NRSC-5 ausente. Use nrsc5.exe e suas DLLs em app/tools/nrsc5." }, statusCode: 503);
    if (!await nrsc5Job.WaitAsync(0, cancellation))
        return Results.Conflict(new { error = "O decodificador NRSC-5 está ocupado." });
    try
    {
        if (request.HttpContext.Features.Get<IHttpMaxRequestBodySizeFeature>() is { IsReadOnly: false } limit)
            limit.MaxRequestBodySize = Nrsc5Receiver.MaximumBytes;
        return await Run(async () => Results.Ok(await Nrsc5Receiver.Decode(tools, program, request.Body, (int)length, cancellation)));
    }
    finally { nrsc5Job.Release(); }
});

app.MapPost("/api/decode/freedv/{mode}",async (string mode,HttpRequest request,CancellationToken cancellation) =>
{
    if(request.ContentLength is not long size||!FreeDvReceiver.Accepts(mode,size))
        return Results.BadRequest(new {error="Envie áudio PCM mono de 8 kHz e 1 a 180 s em FreeDV 1600, 700D ou 700E."});
    if(!await m17VoiceJob.WaitAsync(0,cancellation))
        return Results.Conflict(new {error="Decodificador Codec2 ocupado."});
    try
    {
        return await Run(async () =>
        {
            var data=new byte[(int)size];
            await request.Body.ReadExactlyAsync(data,cancellation);
            var path=Path.Combine(AppContext.BaseDirectory,"tools","codec2","libcodec2.dll");
            return Results.Ok(FreeDvReceiver.Decode(path,mode,data,cancellation));
        });
    }
    finally{m17VoiceJob.Release();}
});

app.MapPost("/api/decode/same",async (HttpRequest request,CancellationToken cancellation) =>
{
    if(!int.TryParse(request.Query["rate"],out var rate)||rate is <8000 or >96000||
        request.ContentLength is not long length||length<rate/2||length>Math.Min(16_000_000,rate*360L)||length%2!=0)
        return Results.BadRequest(new {error="Envie PCM mono de 16 bits entre 8 e 96 kHz, com até 180 s e 16 MB."});
    if(!await weakSignalJob.WaitAsync(0,cancellation))
        return Results.Conflict(new {error="O decodificador de áudio está ocupado."});
    try
    {
        return await Run(async ()=>
        {
            var file=Path.Combine(Path.GetTempPath(),$"rf95-{Guid.NewGuid():N}.pcm");
            try
            {
                await using(var target=new FileStream(file,FileMode.CreateNew,FileAccess.Write,FileShare.None,65536,true))
                {
                    await request.Body.CopyToAsync(target,cancellation);
                    if(target.Length!=length)throw new InvalidOperationException("O trecho PCM está incompleto.");
                }
                var args=new[]{"--rate",rate.ToString(System.Globalization.CultureInfo.InvariantCulture),"--file",file};
                var lines=Encoding.UTF8.GetString(await tools.RunBinary("samedec",args,65536,
                    TimeSpan.FromSeconds(22),cancellation)).Split('\n',
                    StringSplitOptions.RemoveEmptyEntries|StringSplitOptions.TrimEntries);
                return Results.Ok(new {engine="samedec",rate,lines});
            }
            finally{File.Delete(file);}
        });
    }
    finally{weakSignalJob.Release();}
});

app.MapPost("/api/decode/js8/{mode}",async (string mode,HttpRequest request,CancellationToken cancellation) =>
{
    var seconds=Js8FileDecoder.Seconds(mode);
    if(seconds==0||request.ContentLength!=seconds*24000L||!int.TryParse(request.Query["low"],out var low)||
        !int.TryParse(request.Query["high"],out var high)||low is <50 or >4950||high is <100 or >5000||high-low<50)
        return Results.BadRequest(new {error="Envie uma janela JS8 PCM mono de 12 kHz e informe uma faixa de áudio válida."});
    if(!await weakSignalJob.WaitAsync(0,cancellation))
        return Results.Conflict(new {error="O decodificador de sinais fracos está ocupado."});
    try
    {
        return await Run(async ()=>Results.Ok(await Js8FileDecoder.Decode(tools,mode,low,high,request.Body,
            seconds*24000,cancellation)));
    }
    finally{weakSignalJob.Release();}
});

app.MapPost("/api/decode/imbe", (HttpRequest request) => Run(() => ImbeVoice.Decode(request)));
app.MapGet("/api/decode/tetra-reference", tetraReferenceVoice.Status);
app.MapPost("/api/decode/tetra-reference", tetraReferenceVoice.Decode);
app.MapPost("/api/decode/ambe/{mode}", (HttpRequest request,string mode) => Run(() => ImbeVoice.Decode(request,mode)));
app.MapPost("/api/decode/m17-voice/{rate:int}",async (int rate,HttpRequest request,CancellationToken cancellation) =>
{
    if(rate is not (3200 or 1600)||request.ContentLength is not long size||size<8||size>M17Voice.MaxBytes||size%8!=0)
        return Results.BadRequest(new {error="Envie quadros Codec2 completos de 8 bytes no modo 3200 ou 1600."});
    if(!await m17VoiceJob.WaitAsync(0,cancellation))return Results.Conflict(new {error="Decodificador Codec2 ocupado."});
    try
    {
        return await Run(async () =>
        {
            var data=new byte[(int)size];
            await request.Body.ReadExactlyAsync(data,cancellation);
            var path=Path.Combine(AppContext.BaseDirectory,"tools","codec2","libcodec2.dll");
            return Results.File(M17Voice.Decode(path,rate,data,cancellation),"audio/wav");
        });
    }
    finally{m17VoiceJob.Release();}
});

await app.StartAsync();
var backgroundJobs = Task.WhenAll(decodeQueue.Work(app.Lifetime.ApplicationStopping),
    decodeQueue.Work(app.Lifetime.ApplicationStopping,receiver:true));
var address = app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single();
var link = $"{address}/#{token}";
Console.WriteLine("Estação RF 95");
Console.WriteLine(link);
if (!args.Contains("--sem-browser"))
{
    try
    {
        var edge = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
            "Microsoft", "Edge", "Application", "msedge.exe");
        if (File.Exists(edge))
        {
            var edgeInfo = new ProcessStartInfo(edge) { UseShellExecute = false };
            edgeInfo.ArgumentList.Add($"--app={link}");
            Process.Start(edgeInfo);
        }
        else Process.Start(new ProcessStartInfo(link) { UseShellExecute = true });
    }
    catch (Exception ex) when (ex is InvalidOperationException or System.ComponentModel.Win32Exception)
    {
        Console.WriteLine("Abra a URL acima no navegador.");
    }
}
await app.WaitForShutdownAsync();
await Task.WhenAll(backgroundJobs,rotorPass.Completion);

ArchiveEntry? FindArchive(Guid id)
{
    return File.Exists(IqPath46(id))?ReadArchiveMetadata(id):null;
}

async Task<(string State,long? ActualBytes,string? Sha256)> InspectArchiveIq(Guid id,ArchiveEntry entry,CancellationToken cancellation)
{
    var file=IqPath46(id);
    if(!File.Exists(file))return ("missing",null,null);
    await using var input=new FileStream(file,FileMode.Open,FileAccess.Read,FileShare.Read,65536,
        FileOptions.Asynchronous|FileOptions.SequentialScan);
    var actualBytes=input.Length;
    if(actualBytes!=entry.Bytes||actualBytes<2||actualBytes>archiveBytes||actualBytes%2!=0)
        return ("size",actualBytes,null);
    if(string.IsNullOrEmpty(entry.Sha256))return ("legacy",actualBytes,null);
    var hash=Convert.ToHexString(await SHA256.HashDataAsync(input,cancellation));
    return (string.Equals(hash,entry.Sha256,StringComparison.OrdinalIgnoreCase)?"valid":"checksum",actualBytes,hash);
}

static bool ValidScheduledRx(ScheduledRx receiver)
{
    if(receiver.SegmentSeconds is int seconds)
    {
        if(receiver.Milliseconds!=0||seconds is <1 or >600)return false;
    }
    else if(receiver.Milliseconds is <25 or >2000 || (long)receiver.Rate*receiver.Milliseconds/1000*2>archiveBytes)return false;
    return receiver.Source switch
    {
        "hackrf" => receiver.Frequency is >=1_000_000 and <=6_000_000_000 &&
            receiver.Rate is 8_000_000 or 10_000_000 or 16_000_000 or 20_000_000 &&
            ValidGain(receiver.Lna,receiver.Vga)&&ValidHackRfSerial(receiver.Serial),
        "pluto" => receiver.Frequency is >=70_000_000 and <=6_000_000_000 &&
            receiver.Rate is 2_400_000 or 3_200_000 or 4_000_000 &&
            ValidPlutoGain(receiver.GainMode,receiver.GainDb)&&receiver.Serial is null,
        _ => false
    };
}

async Task<JsonElement> CompleteScheduledRx(DecodeJob job,CancellationToken cancellation)
{
    var plan=job.Receiver;
    if(plan is null||!ValidScheduledRx(plan))throw new InvalidOperationException("Configuração da gravação inválida.");
    if(plan.SegmentSeconds is int seconds)return await CompleteScheduledSegments(job,plan,seconds,cancellation);
    var archived=ReadArchiveMetadata(job.Id);
    if(archived is not null)
    {
        await RequireScheduledIqIntegrity(job.Id,archived,"Captura curta",cancellation);
        var target=(long)archived.Rate*plan.Milliseconds/1000*2;
        if(archived.Bytes!=target)throw IncompleteScheduledClip(archived.Bytes,target,archived.Id);
        return JsonSerializer.SerializeToElement(new {captureId=archived.Id,entry=archived},archiveJson);
    }
    if(scheduledArchive.Pending(job.Id))
        throw new IOException("Recuperação pendente: a captura curta tem dados sem metadados confirmados. A fonte não foi acionada novamente.");
    if(job.RecoveredAfterRestart)throw InterruptedWithoutArchivedIq();
    var expected=(long)plan.Rate*plan.Milliseconds/1000*2;
    EnsureArchiveRoom(expected);
    if(plan.Deadline is DateTimeOffset deadline&&DateTimeOffset.UtcNow.AddMilliseconds(plan.Milliseconds)>=deadline)
        throw new InvalidOperationException("A janela da passagem terminou.");
    var started=DateTimeOffset.UtcNow;
    var rate=plan.Rate;
    var frequency=plan.Frequency;
    byte[] data;
    await using(await tools.Reserve(cancellation,wait:false))
    {
        if(plan.Source=="pluto")
            (data,rate,frequency)=await CapturePluto(new PlutoRequest(frequency,rate,plan.Milliseconds,plan.GainMode,plan.GainDb),cancellation);
        else
            data=await CaptureHackRf(new CaptureRequest(frequency,rate,plan.Milliseconds,plan.Lna,plan.Vga,plan.Serial),cancellation);
    }
    var setup=plan.Source=="pluto"?(plan.GainMode=="manual"?"Manual "+plan.GainDb+" dB":plan.GainMode):
        "IF "+plan.Lna+" dB · BB "+plan.Vga+" dB"+HackRfSerialLabel(plan.Serial);
    var note=string.IsNullOrWhiteSpace(plan.Label)?"Gravação agendada · UTC do PC":$"{plan.Label} · Gravação agendada · UTC do PC";
    var targetBytes=(long)rate*plan.Milliseconds/1000*2;
    if(data.Length<targetBytes)note+=" · trecho incompleto";
    var entry=new ArchiveEntry(job.Id.ToString("N"),started,frequency,rate,data.Length,note,
        plan.Source=="pluto"?"Pluto · Agendado":n100 is null?"HackRF · Agendado":"HackRF · N100 SSH · Agendado",plan.Antenna,setup);
    await archiveWrites.WaitAsync(cancellation);
    try
    {
        EnsureArchiveRoom(entry.Bytes);
        entry=await scheduledArchive.Store(job.Id,entry,data,cancellation);
    }
    finally{archiveWrites.Release();}
    if(entry.Bytes!=targetBytes)throw IncompleteScheduledClip(entry.Bytes,targetBytes,entry.Id);
    return JsonSerializer.SerializeToElement(new {captureId=entry.Id,entry},archiveJson);
}

static IOException IncompleteScheduledClip(long actual,long target,string id)=>new(
    $"Captura curta interrompida. Trecho preservado no Arquivo: {actual/2} de {target/2} pares I/Q (ID {id}).");

static IOException InterruptedWithoutArchivedIq()=>new(
    "A gravação estava em execução antes do reinício e nenhum I/Q foi confirmado no Arquivo. A fonte não foi acionada novamente.");

async Task RequireScheduledIqIntegrity(Guid id,ArchiveEntry part,string label,CancellationToken cancellation)
{
    var (state,_,_)=await InspectArchiveIq(id,part,cancellation);
    if(state=="valid")return;
    var reason=state switch
    {
        "missing"=>"arquivo I/Q ausente",
        "size"=>"tamanho do I/Q divergente",
        "checksum"=>"SHA-256 divergente",
        _=>"SHA-256 não disponível"
    };
    throw new InvalidOperationException($"Não foi possível recuperar a gravação como concluída. {label}: {reason}.");
}

async Task<JsonElement> CompleteScheduledSegments(DecodeJob job,ScheduledRx plan,int seconds,CancellationToken cancellation)
{
    var id=job.Id;
    var targetBytes=(long)plan.Rate*seconds*2;
    ArchiveEntry[] SavedParts()=>ArchiveItems().Where(entry=>entry.RecordingSession==id).OrderBy(entry=>entry.Segment).ToArray();
    var parts=SavedParts();
    if(parts.Length>0)
    {
        var first=parts[0];
        var rate=plan.Rate;
        var frequency=plan.Frequency;
        if(plan.Source=="pluto"&&first.Rate is >=2_000_000 and <=5_000_000&&
           Math.Abs(first.Frequency-plan.Frequency)<=1000)
        {
            rate=first.Rate;
            frequency=first.Frequency;
            targetBytes=(long)rate*seconds*2;
        }
        long verifiedBytes=0;
        for(var i=0;i<parts.Length;i++)
        {
            var part=parts[i];
            var progress=$"Prefixo confirmado no Arquivo: {i} parte(s), com {verifiedBytes/2} de {targetBytes/2} pares I/Q.";
            if(part.Segment!=i+1||part.FirstSample!=verifiedBytes/2||part.Frequency!=frequency||
                part.Rate!=rate||part.RecordingTargetBytes!=targetBytes||part.Bytes<=0||
                part.Bytes%2!=0||part.Bytes>targetBytes-verifiedBytes)
                throw new InvalidOperationException($"Parte esperada {i+1}: índice, sintonia ou tamanho incompatível. {progress}");
            if(!Guid.TryParseExact(part.Id,"N",out var partId))
                throw new InvalidOperationException($"Parte {part.Segment}: identificador inválido. {progress}");
            try
            {
                await RequireScheduledIqIntegrity(partId,part,$"Parte {part.Segment}",cancellation);
            }
            catch(InvalidOperationException error)
            {
                throw new InvalidOperationException($"{error.Message} {progress}",error);
            }
            verifiedBytes+=part.Bytes;
        }
        if(verifiedBytes!=targetBytes)throw new InvalidOperationException(
            $"A gravação anterior parou antes do fim. Prefixo confirmado no Arquivo: {parts.Length} parte(s), com {verifiedBytes/2} de {targetBytes/2} pares I/Q.");
        var diagnostics=SegmentDiagnosticsPath(id);
        if(File.Exists(diagnostics))
        {
            static bool Matches(JsonElement obj,string key,long expected) =>
                obj.TryGetProperty(key,out var value)&&value.ValueKind==JsonValueKind.Number&&
                value.TryGetInt64(out var actual)&&actual==expected;
            static bool TextMatches(JsonElement obj,string key,string expected) =>
                obj.TryGetProperty(key,out var value)&&value.ValueKind==JsonValueKind.String&&value.GetString()==expected;
            const string invalid="Partes íntegras preservadas, mas o diagnóstico não confirma a conclusão desta sessão.";
            try
            {
                await using var stream=File.OpenRead(diagnostics);
                if(stream.Length>1_048_576)throw new InvalidOperationException(invalid);
                using var report=await JsonDocument.ParseAsync(stream,cancellationToken:cancellation);
                var root=report.RootElement;
                if(root.ValueKind!=JsonValueKind.Object||
                   !root.TryGetProperty("session",out var sid)||sid.ValueKind!=JsonValueKind.String||!sid.TryGetGuid(out var recorded)||recorded!=id||
                   !TextMatches(root,"outcome","complete")||!TextMatches(root,"receiver",plan.Source=="pluto"?"pluto":"hackrf")||
                   !Matches(root,"frequency",frequency)||!Matches(root,"rate",rate)||!Matches(root,"segments",parts.Length)||
                   !Matches(root,"expectedPairs",targetBytes/2)||!Matches(root,"savedPairs",verifiedBytes/2))
                    throw new InvalidOperationException(invalid);
                // Older reports predate throughput metrics. When present they must agree with the archive.
                if(root.TryGetProperty("throughput",out var stats)&&(stats.ValueKind!=JsonValueKind.Object||
                   !Matches(stats,"receivedBytes",targetBytes)||!Matches(stats,"savedBytes",verifiedBytes)))
                    throw new InvalidOperationException(invalid);
            }
            catch(JsonException ex){throw new InvalidOperationException(invalid,ex);}
        }
        return JsonSerializer.SerializeToElement(new {recordingId=id,segments=parts.Length,bytes=verifiedBytes,targetBytes},archiveJson);
    }
    if(job.RecoveredAfterRestart)throw InterruptedWithoutArchivedIq();
    using var window=CancellationTokenSource.CreateLinkedTokenSource(cancellation);
    if(plan.Deadline is DateTimeOffset end)
    {
        var left=end-DateTimeOffset.UtcNow;
        if(left.TotalSeconds<seconds)throw new InvalidOperationException("Tempo insuficiente antes do fim da passagem.");
        window.CancelAfter(left);
    }
    var request=new SegmentRequest(plan.Frequency,plan.Rate,plan.Lna,plan.Vga,seconds,plan.Antenna,plan.Serial,plan.Diagnostics);
    try
    {
        var (segments,bytes)=await RecordSegments(request,id,targetBytes,null,window.Token,plan.Label,
            plan.Source=="pluto"?plan:null);
        targetBytes=bytes;
        return JsonSerializer.SerializeToElement(new {recordingId=id,segments,bytes,targetBytes},archiveJson);
    }
    catch(OperationCanceledException) when(!cancellation.IsCancellationRequested)
    {
        throw new TimeoutException("A passagem terminou. " + SavedProgress());
    }
    catch(Exception error) when(error is not ReceiverBusyException && error is (IOException or InvalidOperationException or TimeoutException))
    {
        throw new IOException(SavedProgress()+" "+error.Message,error);
    }

    string SavedProgress()
    {
        var saved=SavedParts();
        return saved.Length==0?"Nenhum par I/Q foi salvo.":
            $"Partes preservadas no Arquivo: {saved.Length}, com {saved.Sum(part=>part.Bytes)/2} de {(saved[0].RecordingTargetBytes??targetBytes)/2} pares I/Q.";
    }
}

async Task<ArchiveEntry> StoreArchive(ArchiveEntry entry,Stream input,CancellationToken cancellation)
{
    await archiveWrites.WaitAsync(cancellation);
    try
    {
        EnsureArchiveRoom(entry.Bytes);
        return await WriteArchive(entry,input,cancellation);
    }
    finally {archiveWrites.Release();}
}

async Task<Guid> CreateDemoRecording(CancellationToken cancellation)
{
    const int rate=384_000,secondsPerPart=3;
    const long frequency=98_500_000;
    var tones=new[] { 523, 659, 784 };
    var pairs=rate*secondsPerPart;
    var targetBytes=(long)pairs*2*tones.Length;
    var session=Guid.NewGuid();
    var started=DateTimeOffset.UtcNow;
    var profile=new RadioProfile("WFM",frequency,15000,180000,0,false,0,FmStereo:false);
    double phase=0;
    await archiveWrites.WaitAsync(cancellation);
    try
    {
        EnsureArchiveRoom(targetBytes);
        var data=new byte[pairs*2];
        for(var part=0;part<tones.Length;part++)
        {
            for(var sample=0;sample<pairs;sample++)
            {
                if((sample&4095)==0)cancellation.ThrowIfCancellationRequested();
                var t=(double)sample/rate;
                var modulation=(.64+.22*Math.Sin(2*Math.PI*2*t))*Math.Sin(2*Math.PI*tones[part]*t);
                phase+=2*Math.PI*(16_000+52_000*modulation)/rate;
                data[2*sample]=unchecked((byte)(sbyte)Math.Round(84*Math.Cos(phase)));
                data[2*sample+1]=unchecked((byte)(sbyte)Math.Round(84*Math.Sin(phase)));
            }
            var entry=new ArchiveEntry(Guid.NewGuid().ToString("N"),started.AddSeconds(part*secondsPerPart),
                frequency,rate,data.Length,$"Demonstração FM · parte {part+1} · tom {tones[part]} Hz","Simulação · FM segmentada",
                Radio:profile,FirstSample:(long)pairs*part,RecordingSession:session,Segment:part+1,RecordingTargetBytes:targetBytes);
            using var input=new MemoryStream(data,writable:false);
            await WriteArchive(entry,input,cancellation);
        }
    }
    finally {archiveWrites.Release();}
    return session;
}

async Task<(int Segments,long SavedBytes)> RecordSegments(SegmentRequest request,Guid session,long targetBytes,
    Action<long>? onPart,CancellationToken cancellation,string? label=null,ScheduledRx? pluto=null)
{
    await using var reservation=await tools.Reserve(cancellation,wait:false);
    var sourceName=n100 is null?"HackRF · gravação segmentada":"HackRF · N100 SSH · gravação segmentada";
    var setup=$"LNA {request.Lna} dB · VGA {request.Vga} dB"+HackRfSerialLabel(request.Serial);
    if(pluto is not null)
    {
        var (rate,frequency)=await ConfigurePluto(request.Frequency,request.Rate,pluto.GainMode,pluto.GainDb,cancellation);
        if(pluto.Deadline is DateTimeOffset end&&DateTimeOffset.UtcNow.AddSeconds(request.Seconds)>end)
            throw new InvalidOperationException("Tempo insuficiente antes do fim da passagem.");
        request=request with {Rate=rate,Frequency=frequency};
        targetBytes=(long)rate*request.Seconds*2;
        sourceName="Pluto · gravação segmentada";
        setup=pluto.GainMode=="manual"?$"Manual {pluto.GainDb} dB":pluto.GainMode??"";
    }
    EnsureArchiveRoom(targetBytes);
    var partBytes=Math.Min(32_000_000,request.Rate*2);
    var buffer=new byte[partBytes];
    var otherBuffer=new byte[partBytes];
    var started=DateTimeOffset.UtcNow;
    var used=0;
    long queued=0;
    long saved=0;
    var segments=0;
    var firmware=pluto is null&&request.Diagnostics?new HackRfStreamDiagnostics():null;
    long segmentHostBytes=0;
    var throughput=new SegmentThroughput();
    var streamCompleted=false;
    Task pendingWrite=Task.CompletedTask;
    async Task SubmitPart()
    {
        await pendingWrite;
        var usable=used&~1;
        if(usable==0)return;
        var next=segments+1;
        var note=string.IsNullOrWhiteSpace(label)?$"Sessão {session:N} · parte {next}":$"{label} · parte {next}";
        var entry=new ArchiveEntry(Guid.NewGuid().ToString("N"),started.AddSeconds(queued/(2d*request.Rate)),
            request.Frequency,request.Rate,usable,note,sourceName,
            request.Antenna,setup,FirstSample:queued/2,
            RecordingSession:session,Segment:next,RecordingTargetBytes:targetBytes);
        var completedBuffer=buffer;
        (buffer,otherBuffer)=(otherBuffer,buffer);
        used=0;
        queued+=usable;
        pendingWrite=SavePart(entry,completedBuffer,usable,next);
    }

    async Task SavePart(ArchiveEntry entry,byte[] data,int length,int number)
    {
        using var input=new MemoryStream(data,0,length,writable:false);
        await StoreArchive(entry,input,app.Lifetime.ApplicationStopping);
        saved+=length;
        throughput.Saved();
        segments=number;
        onPart?.Invoke(length);
    }

    try
    {
        if(pluto is not null)
        {
            await StreamPlutoCi8(targetBytes/2,async (data,_) =>
            {
                throughput.Received(data.Length);
                var accepted=(int)Math.Min(data.Length,targetBytes-queued-used);
                var excess=data.Length>accepted;
                data=data[..accepted];
                while(!data.IsEmpty)
                {
                    var count=Math.Min(data.Length,buffer.Length-used);
                    data[..count].CopyTo(buffer.AsMemory(used));
                    used+=count;
                    data=data[count..];
                    if(used==buffer.Length)await SubmitPart();
                }
                if(excess)throw new IOException("O receptor excedeu a duração da gravação.");
            },cancellation);
        }
        else await tools.StreamHackRf([..HackRfSerialArguments(request.Serial),"-f",Number(request.Frequency),"-s",Number(request.Rate),"-l",Number(request.Lna),
            "-g",Number(request.Vga),"-n",Number(targetBytes/2),..(firmware is null?Array.Empty<string>():new[]{"-B"})],
            async (source,progress,deadline)=>
            {
                int count;
                started=DateTimeOffset.UtcNow;
                while((count=await source.ReadAsync(buffer.AsMemory(used),deadline))>0)
                {
                    Interlocked.Add(ref segmentHostBytes,count);
                    progress();
                    throughput.Received(count);
                    // Keep the in-range prefix for the final SubmitPart, even on overshoot.
                    var accepted=(int)Math.Min(count,targetBytes-queued-used);
                    used+=accepted;
                    if(accepted<count)throw new IOException("O receptor excedeu a duração da gravação.");
                    if(used==buffer.Length)await SubmitPart();
                }
            },TimeSpan.FromSeconds(15),cancellation,firmware is null?null:line=>firmware.Record(session,line,Interlocked.Read(ref segmentHostBytes)));
        streamCompleted=true;
    }
    finally
    {
        try
        {
            if(!app.Lifetime.ApplicationStopping.IsCancellationRequested)await SubmitPart();
            await pendingWrite;
        }
        finally
        {
            if(!app.Lifetime.ApplicationStopping.IsCancellationRequested)
            {
                var stats=firmware?.Read(session);
                var report=new {
                    session,receiver=pluto is null?"hackrf":"pluto",request.Serial,request.Frequency,request.Rate,
                    startedUtc=started,endedUtc=DateTimeOffset.UtcNow,segments,expectedPairs=targetBytes/2,savedPairs=saved/2,
                    outcome=cancellation.IsCancellationRequested?"interrupted":!streamCompleted?"failed":saved==targetBytes?"complete":"incomplete",
                    counterState=pluto is not null?"not-applicable":firmware is null?"disabled":stats is null?"not-reported":"reported",
                    firmware=stats,hardwareLostPairs=(long?)null,
                    throughput=throughput.Snapshot(targetBytes,saved)
                };
                var path=SegmentDiagnosticsPath(session);
                try
                {
                    await SegmentReport.Publish(path,report,archiveJson,app.Lifetime.ApplicationStopping);
                }
                catch(Exception ex) when(ex is IOException or UnauthorizedAccessException or OperationCanceledException)
                {
                    // Do not invalidate archived I/Q when only its diagnostic could not be saved.
                    app.Logger.LogWarning(ex,"Diagnóstico da sessão {Session} não publicado.",session);
                }
            }
        }
    }
    if(saved!=targetBytes)throw new IOException("O fluxo I/Q terminou antes da duração solicitada.");
    return (segments,saved);
}

string SegmentDiagnosticsPath(Guid session)=>Path.Combine(archive,"diagnosticos-segmentos",session.ToString("N")+".json");

string IqPath46(Guid id)
{
    var name=id.ToString("N")+".iq";
    var legacy=Path.Combine(archive,name);
    if(File.Exists(legacy))return legacy;
    var entry=ReadArchiveMetadata(id);
    return entry==null?legacy:Path.Combine(archive,MediaFolders46.Desk(entry.Desk),name);
}

async Task<ArchiveEntry> WriteArchive(ArchiveEntry entry,Stream input,CancellationToken cancellation)
{
    Directory.CreateDirectory(archive);
    var folder=MediaFolders46.Folder(archive,MediaFolders46.Desk(entry.Desk));
    var file=Path.Combine(folder,entry.Id+".iq");
    var meta=Path.Combine(archive,entry.Id+".json");
    var pending=meta+".new";
    if(File.Exists(meta)||File.Exists(file)||File.Exists(pending))
        throw new IOException("Já existem dados ou metadados em recuperação para esta captura.");
    bool ownsData=false,ownsPending=false;
    try
    {
        using var checksum=IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        var buffer=new byte[65536];
        await using(var target=File.Open(file,FileMode.CreateNew,FileAccess.Write,FileShare.None))
        {
            ownsData=true;
            int count;
            while((count=await input.ReadAsync(buffer,cancellation))>0)
            {
                if(target.Length+count>entry.Bytes)throw new IOException("A captura excedeu o tamanho declarado.");
                await target.WriteAsync(buffer.AsMemory(0,count),cancellation);
                checksum.AppendData(buffer,0,count);
            }
            if(target.Length!=entry.Bytes)throw new IOException("A transferência da captura foi interrompida.");
            target.Flush(flushToDisk:true);
        }
        entry=entry with {Sha256=Convert.ToHexString(checksum.GetHashAndReset())};
        await using(var output=File.Open(pending,FileMode.CreateNew,FileAccess.Write,FileShare.None))
        {
            ownsPending=true;
            await JsonSerializer.SerializeAsync(output,entry,cancellationToken:cancellation);
            output.Flush(flushToDisk:true);
        }
        File.Move(pending,meta);
        ownsPending=false;
        return entry;
    }
    finally
    {
        if(ownsData&&!File.Exists(meta)&&File.Exists(file))File.Delete(file);
        if(ownsPending&&File.Exists(pending))File.Delete(pending);
    }
}

ArchiveLimit ReadArchiveLimit()
{
    try
    {
        var limit=JsonSerializer.Deserialize<ArchiveLimit>(File.ReadAllText(archivePolicyPath),archiveJson);
        if(limit is null||!ValidArchiveLimit(limit))throw new IOException("O limite do Arquivo precisa ser reconfigurado.");
        return limit;
    }
    catch(FileNotFoundException) {return new ArchiveLimit(0,0);}
    catch(JsonException) {throw new IOException("O limite do Arquivo precisa ser reconfigurado.");}
}

long ArchiveUsage()=>Directory.Exists(archive)?
    new DirectoryInfo(archive).EnumerateFiles("*",new EnumerationOptions{RecurseSubdirectories=true,MaxRecursionDepth=1,AttributesToSkip=FileAttributes.ReparsePoint,IgnoreInaccessible=false}).Where(file=>file.Extension is ".iq" or ".recovery-iq").Sum(file=>file.Length):0;

void EnsureArchiveRoom(long bytes)
{
    var limit=ReadArchiveLimit();
    if(limit.MaxBytes>0&&ArchiveUsage()>limit.MaxBytes-bytes)
        throw new IOException("A captura ultrapassaria o limite de I/Q do Arquivo.");
    if(ArchiveDrive().AvailableFreeSpace<bytes+limit.ReserveBytes+16_384)
        throw new IOException("A captura ultrapassaria a reserva livre do volume do Arquivo.");
}

static bool ValidArchiveLimit(ArchiveLimit limit)=>
    limit.MaxBytes is >=0 and <=100_000_000_000_000 && limit.ReserveBytes is >=0 and <=100_000_000_000_000;

async Task<byte[]> CaptureHackRf(CaptureRequest request,CancellationToken cancellation)
{
    if(n100 is not null){
        if(request.AwaitTrigger)throw new InvalidOperationException("Trigger externo indisponível no modo N100.");
        var pairs=checked((int)((long)request.SampleRate*request.Milliseconds/1000));
        var bytes=await n100.Collect("hackrf_transfer",
            [..HackRfSerialArguments(request.Serial),"-f",Number(request.Frequency),"-s",Number(request.SampleRate),
             "-n",Number(pairs),"-l",Number(request.Lna),"-g",Number(request.Vga)],checked(2*pairs),TimeSpan.FromSeconds(12),cancellation);
        if(bytes.Length!=2*pairs)throw new InvalidOperationException("N100 retornou uma captura incompleta.");
        return bytes;
    }
    var file=Path.Combine(Path.GetTempPath(),$"rf95-{Guid.NewGuid():N}.iq");
    try
    {
        var samples=(long)request.SampleRate*request.Milliseconds/1000;
        try
        {
            await tools.Run("hackrf_transfer",
                [..HackRfSerialArguments(request.Serial),"-r",file,"-f",Number(request.Frequency),"-s",Number(request.SampleRate),
                 "-n",Number(samples),"-l",Number(request.Lna),"-g",Number(request.Vga),
                 ..(request.AwaitTrigger?new[]{"-H"}:Array.Empty<string>())],
                TimeSpan.FromSeconds(12),cancellation);
        }
        catch(TimeoutException) when(request.AwaitTrigger)
        {
            throw new TimeoutException("A captura configurada para trigger externo não terminou em 12 segundos. Ensaio encerrado.");
        }
        var length=new FileInfo(file).Length;
        if(length==0||length%2!=0||length>samples*2)throw new InvalidOperationException("O dispositivo não retornou uma captura I/Q válida.");
        return await File.ReadAllBytesAsync(file,cancellation);
    }
    finally {File.Delete(file);}
}

async Task<(byte[] Data,int Rate,long Frequency)> CapturePluto(PlutoRequest request,CancellationToken cancellation)
{
    var (rate,frequency)=await ConfigurePluto(request.Frequency,request.SampleRate,request.GainMode,request.GainDb,cancellation);
    var samples=(int)((long)rate*request.Milliseconds/1000);
    return (await ReadConfiguredPluto(samples,cancellation),rate,frequency);
}
async Task<byte[]> ReadConfiguredPluto(int samples,CancellationToken cancellation,int buffer=16384)
{
    var raw=await tools.RunBinary("iio_readdev",PlutoReadArguments(samples,buffer),samples*4,TimeSpan.FromSeconds(15),cancellation);
    if(raw.Length==0||raw.Length%4!=0)throw new InvalidOperationException("O Pluto não retornou pares I/Q completos.");
    var converted=new byte[raw.Length/2];
    ConvertPluto(raw,converted);
    return converted;
}

static bool TryArchiveTags(IEnumerable<string?> input, out string[] tags)
{
    var values=input.Take(13).Select(tag=>tag?.Trim()).ToArray();
    if(values.Length>12||
        values.Any(tag=>string.IsNullOrWhiteSpace(tag)||tag.Length>24||tag.Contains(',')||tag.Any(char.IsControl)))
    {
        tags=[];
        return false;
    }
    tags=values.OfType<string>().Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
    return true;
}

ArchiveEntry? ReadArchiveMetadata(Guid id)
{
    var meta=Path.Combine(archive,id.ToString("N")+".json");
    try { return JsonSerializer.Deserialize<ArchiveEntry>(File.ReadAllText(meta)); }
    catch(Exception ex) when(ex is FileNotFoundException or DirectoryNotFoundException or JsonException) { return null; }
}

static DriveInfo ArchiveDrive() => new(Path.GetPathRoot(AppContext.BaseDirectory)
    ?? throw new IOException("Não foi possível localizar o volume do Arquivo."));

static bool ValidSessionClipOrigin(SessionClipOrigin? origin,long firstSample,long pairs)
{
    if(origin is null||!Guid.TryParse(origin.SessionId,out var sessionId)||sessionId==Guid.Empty||
       origin.Parts is not {Length:>=1 and <=16})return false;
    var next=firstSample;
    foreach(var part in origin.Parts)
    {
        if(part is null||!Guid.TryParse(part.ArchiveId,out var archiveId)||archiveId==Guid.Empty||
           part.FirstSample!=next||part.OffsetInPart<0||
           part.OffsetInPart>part.FirstSample||part.PartUtc==default||part.Pairs<1||part.Pairs>pairs-(next-firstSample)||
           next>9_007_199_254_740_991L-part.Pairs)return false;
        next+=part.Pairs;
    }
    return next-firstSample==pairs;
}
static string Number(long value) => value.ToString(CultureInfo.InvariantCulture);
static bool ValidHackRfSerial(string? serial)=>serial is null||Regex.IsMatch(serial,@"\A[0-9a-fA-F]{32}\z");
static string[] HackRfSerialArguments(string? serial)=>serial is null?[]:["-d",serial];
static string HackRfSerialLabel(string? serial)=>serial is null?"":" · serial "+serial;
static bool ValidGain(int lna, int vga) => lna is >= 0 and <= 40 && lna % 8 == 0 && vga is >= 0 and <= 62 && vga % 2 == 0;
static bool ValidPlutoGain(string? mode, int? gain) =>
    mode is null or "slow_attack" or "fast_attack" || (mode == "manual" && gain is >= 0 and <= 60);
string[] PlutoReadArguments(long? samples, int buffer)
{
    string[] count = samples is long amount ? ["-s", Number(amount)] : [];
    return ["-u", plutoUri, "-b", Number(buffer), ..count, "cf-ad9361-lpc", "voltage0", "voltage1"];
}
static void ConvertPluto(ReadOnlySpan<byte> input, Span<byte> output)
{
    for (var i = 0; i < input.Length / 2; i++)
    {
        var code = BinaryPrimitives.ReadInt16LittleEndian(input.Slice(i * 2, 2));
        output[i] = unchecked((byte)(sbyte)Math.Clamp(code >> 4, -128, 127));
    }
}
async Task StreamPlutoCi8(long? samples,Func<ReadOnlyMemory<byte>,CancellationToken,Task> write,CancellationToken cancellation)
{
    var input=new byte[131072];
    var converted=new byte[input.Length/2];
    var carry=0;
    await tools.Stream("iio_readdev",PlutoReadArguments(samples,32768),async (source,progress,deadline) =>
    {
        int count;
        while((count=await source.ReadAsync(input.AsMemory(carry),deadline))>0)
        {
            progress();
            var usable=(count+carry)&~3;
            if(usable>0)
            {
                ConvertPluto(input.AsSpan(0,usable),converted);
                await write(converted.AsMemory(0,usable/2),deadline);
            }
            carry=count+carry-usable;
            if(carry!=0)Array.Copy(input,usable,input,0,carry);
        }
        if(samples.HasValue&&carry!=0)throw new IOException("O Pluto encerrou com um par I/Q incompleto.");
    },TimeSpan.FromSeconds(12),cancellation);
}
async Task<(int Rate, long Frequency)> ConfigurePluto(long requestedFrequency, int requestedRate, string? gainMode,
    int? gainDb, CancellationToken cancellation)
{
    await RequirePlutoTunnel(cancellation);
    var window = TimeSpan.FromSeconds(9);
    var uri=plutoUri;
    var (low, high) = await PlutoLimits(cancellation);
    if (requestedFrequency < low || requestedFrequency > high)
        throw new InvalidOperationException("A frequência está fora da faixa anunciada pelo receptor.");
    var appliedRate = await tools.Run("iio_attr",
        ["-u", uri, "-i", "-c", "ad9361-phy", "voltage0", "sampling_frequency", Number(requestedRate)],
        window, cancellation);
    var appliedFrequency = await tools.Run("iio_attr",
        ["-u", uri, "-o", "-c", "ad9361-phy", "altvoltage0", "frequency", Number(requestedFrequency)],
        window, cancellation);
    if (!int.TryParse(appliedRate.Output.Trim(), out var rate) || rate < 2_000_000 || rate > 5_000_000 ||
        !long.TryParse(appliedFrequency.Output.Trim(), out var frequency) || Math.Abs(frequency - requestedFrequency) > 1000)
        throw new InvalidOperationException("Não foi possível verificar o ajuste de frequência ou taxa no Pluto.");
    if (gainMode != null)
        await tools.Run("iio_attr", ["-u", uri, "-i", "-c", "ad9361-phy", "voltage0", "gain_control_mode", gainMode], window, cancellation);
    if (gainMode == "manual" && gainDb.HasValue)
        await tools.Run("iio_attr", ["-u", uri, "-i", "-c", "ad9361-phy", "voltage0", "hardwaregain", Number(gainDb.Value)], window, cancellation);
    return (rate, frequency);
}
async Task<bool> PlutoTunnelOpen(CancellationToken cancellation)
{
    using var socket = new TcpClient(AddressFamily.InterNetwork);
    using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
    deadline.CancelAfter(TimeSpan.FromSeconds(1));
    try { await socket.ConnectAsync(IPAddress.Loopback, plutoPort, deadline.Token); return true; }
    catch (SocketException) { return false; }
    catch (OperationCanceledException) when (!cancellation.IsCancellationRequested) { return false; }
}
async Task RequirePlutoTunnel(CancellationToken cancellation)
{
    if (!await PlutoTunnelOpen(cancellation))
        throw new InvalidOperationException("Túnel do Pluto fechado neste PC. Use Equipamento → Abrir túnel do Pluto, autentique no terminal e deixe a janela aberta. Depois clique em Ler Pluto no N100.");
}
async Task<(long,long)> PlutoLimits(CancellationToken cancellation)
{
    var limits = await tools.Run("iio_attr",
        ["-u", plutoUri, "-o", "-c", "ad9361-phy", "altvoltage0", "frequency_available"],
        TimeSpan.FromSeconds(8), cancellation);
    var match = Regex.Match(limits.Output, @"\[(\d+)\s+\d+\s+(\d+)\]");
    return match.Success && long.TryParse(match.Groups[1].Value, out var low) && long.TryParse(match.Groups[2].Value, out var high) && low < high
        ? (Math.Max(low, 70_000_000), Math.Min(high, 6_000_000_000))
        : (325_000_000,3_800_000_000);
}

static async Task<IResult> Run(Func<Task<IResult>> action, HttpResponse? response = null, Action<string>? streamFault=null)
{
    try { return await action(); }
    catch (TimeoutException ex) { return Error(ex.Message,504); }
    catch (Exception ex) when (ex is IOException or InvalidOperationException or UnauthorizedAccessException or System.ComponentModel.Win32Exception)
    {
        var message=ex.Message.Contains("Unable to create IIO context ip:127.0.0.1",StringComparison.OrdinalIgnoreCase)
            ? "A porta local do túnel respondeu, mas o IIO do Pluto não completou a conexão. O N100 precisa alcançar 192.168.2.1:30431 pela USB de dados. Feche o túnel antigo, abra Pluto-no-N100.cmd e confira o teste do destino. Detalhe: "+ex.Message
            : ex.Message;
        return Error(message,503);
    }

    IResult Error(string message,int code)
    {
        if(response?.HasStarted!=true)return Results.Json(new { error=message },statusCode:code);
        streamFault?.Invoke(message);
        return Results.Empty;
    }
}

sealed record SweepRequest(int Start, int End, int Resolution, int Lna, int Vga,string? Serial=null);
sealed record ArchiveLimit(long MaxBytes,long ReserveBytes);
sealed record SoapyFront(string Serial,string Key,double Value);
sealed record SoapyListener(string Driver,long Frequency,int Rate);
sealed record SoapyCapture(string Driver,long Frequency,int Rate,int Samples,SoapyFront? Front=null);
sealed record CaptureRequest(long Frequency, int SampleRate, int Milliseconds, int Lna, int Vga,string? Serial=null,bool AwaitTrigger=false);
sealed record PlutoRequest(long Frequency, int SampleRate, int Milliseconds, string? GainMode, int? GainDb);
sealed record DualCaptureRequest(long Frequency,int Milliseconds,int HackRfRate,int PlutoRate,int Lna,int Vga,string? Serial,
    string? PlutoGainMode,int? PlutoGainDb);
sealed record DualCaptureClip(string Name,string? Serial,int Rate,long Frequency,long Pairs,long LaunchTick,
    DateTimeOffset LaunchUtc,DateTimeOffset FinishedUtc,byte[] Data);
sealed record PlutoListen(long Frequency, int SampleRate, string? GainMode, int? GainDb, Guid? Session=null);
sealed record HackRfListen(long Frequency, int SampleRate, int Lna, int Vga, Guid? Session=null,bool Diagnostics=false,string? Serial=null);
[System.Text.Json.Serialization.JsonUnmappedMemberHandling(System.Text.Json.Serialization.JsonUnmappedMemberHandling.Disallow)]
sealed record ArchiveSessionLoss
{
    public required string scope {get;init;}
    public required string sessionId {get;init;}
    public required long overruns {get;init;}
    public required long? longestBytes {get;init;}
    public required bool positionKnown {get;init;}
    public bool Valid()=>scope=="session" && !positionKnown && sessionId is {Length:64} &&
        sessionId.All(c=>c is >= '0' and <= '9' or >= 'a' and <= 'f') &&
        overruns is >=0 and <=9007199254740991L && (longestBytes is null ||
        (longestBytes is >=0 and <=9007199254740991L && (overruns==0)==(longestBytes==0)));
}
sealed record ArchiveEntry(string Id, DateTimeOffset? Time, long Frequency, int Rate, long Bytes, string Note, string Source,
    string? Antenna = null, string? Setup = null, RadioProfile? Radio = null, Guid? Parent = null, long FirstSample = 0,
    long? TriggerSample = null, string? Sha256 = null, Guid? RecordingSession=null, int? Segment=null,
    long? RecordingTargetBytes=null,string[]? Tags=null,int Revision=0,DateTimeOffset? AnnotatedUtc=null,
    SessionClipOrigin? SessionClipOrigin=null,ChannelSourceRegion? SourceRegion=null,ArchiveSessionLoss? SessionLoss=null,string? Desk=null);
sealed record ChannelSourceBlock(string Type,int Value);
sealed record ChannelSourceRegion(string Source,string? ArchiveId,long FirstSample,long EndSampleExclusive,
    long FirstOutputSourceSample,double LowHz,double HighHz,long CenterHz,int Rate,ChannelSourceBlock?[] Blocks)
{
    public bool Fits(int outputRate,long outputCenter,long samples)
    {
        if(Source is null or {Length:>160}||ArchiveId is {Length:>160}||Blocks is not {Length:>=1 and <=12}||
           Rate is <1 or >20000000||CenterHz is <1000000 or >6000000000||FirstSample<0||
           FirstOutputSourceSample<FirstSample||FirstOutputSourceSample>=EndSampleExclusive||
           EndSampleExclusive>9007199254740991||samples<1||!double.IsFinite(LowHz)||!double.IsFinite(HighHz)||
           LowHz>=HighHz||LowHz<CenterHz-Rate*.5||HighHz>CenterHz+Rate*.5||
           Math.Floor((LowHz+HighHz)*.5+.5)!=outputCenter)return false;
        var rate=Rate;
        var center=CenterHz;
        foreach(var block in Blocks)
        {
            if(block is {Type:"center"})center+=block.Value;
            else if(block is {Type:"decimate",Value:>=2}&&rate%block.Value==0)rate/=block.Value;
            else if(block is not {Type:"lowpass",Value:>0}||block.Value>=rate*.5)return false;
        }
        return rate==outputRate&&center==outputCenter&&samples-1<=(EndSampleExclusive-1-FirstOutputSourceSample)/(Rate/rate);
    }
}
sealed record SessionClipOrigin(string SessionId,SessionClipPart?[] Parts);
sealed record SessionClipPart(string ArchiveId,long FirstSample,long Pairs,long OffsetInPart,DateTimeOffset PartUtc);
sealed record ArchiveAnnotation(string? Note,string?[]? Tags,int Revision);
sealed record RadioProfile(string Mode, long TunedHz, int Bandwidth, int ChannelWidth, int Squelch, bool Notch, int Deemphasis,
    bool? FmStereo=null, int? PbtLow=null, int? PbtHigh=null, int? CwPitch=null, int? CwApfHz=null,
    int? SquelchHysteresis=null, int? SquelchHoldMs=null, string? AudioAgc=null,
    int? AudioNotchHz=null, int? AudioNotchWidth=null, int? FmStereoSeparation=null,
    int? NoiseBlanker=null,int? NoiseReduction=null,int? RitHz=null,int? IfGainDb=null,
    int? NoiseBlankerWidthMs=null,int? NoiseBlankerRejectionDb=null,
    int? CwApfCenter=null,bool? CwApfSharp=null,int? CwApfGainDb=null);
sealed record ScanBaseline(string Key, DateTimeOffset Created, int Passes, int[] Counts, double?[] Median, double?[] Mad);

sealed record SweepPlot(double?[] Values,double?[] CentersHz,double?[] WidthsHz,bool[] Covered);

static class SweepCsv
{
    public static SweepPlot Parse(string output, double start, double end, int count)
    {
        var values = new double?[count];
        var centers = new double?[count];
        var widths = new double?[count];
        var covered = new bool[count];
        var columnsPerHz = count / (end - start);
        foreach (var line in output.Split('\n', StringSplitOptions.RemoveEmptyEntries))
        {
            var fields = line.Split(',', StringSplitOptions.TrimEntries);
            if (fields.Length < 7 || !ParseNumber(fields[2], out var low) ||
                !ParseNumber(fields[3], out var high) || high <= low ||
                !ParseNumber(fields[4], out var bin) || bin is <= 0 or > 5000000) continue;
            for (var i = 6; i < fields.Length; i++)
            {
                var left=low+(i-6)*bin;
                var center=left+bin*.5;
                if (center >= high) break;
                if (left >= end || left+bin <= start || !ParseNumber(fields[i], out var power)) continue;
                var first = (int) Math.Ceiling(Math.Clamp((left-start)*columnsPerHz-.5,0,count));
                var last = (int) Math.Ceiling(Math.Clamp((Math.Min(high,left+bin)-start)*columnsPerHz-.5,0,count));
                for (var column=first; column<last; column++) covered[column]=true;
                if (center < start || center >= end) continue;
                var index = Math.Min(count-1, (int)((center-start)*columnsPerHz));
                covered[index]=true;
                if (values[index] is not null && values[index] >= power) continue;
                values[index]=power;centers[index]=center;widths[index]=bin;
            }
        }
        return new SweepPlot(values,centers,widths,covered);
    }

    static bool ParseNumber(string input, out double value) =>
        double.TryParse(input, NumberStyles.Float, CultureInfo.InvariantCulture, out value) && double.IsFinite(value);
}

[Flags]
enum ReceiverFamily { HackRf = 1, Pluto = 2 }

sealed class RadioTools(N100Receiver? remote)
{
    static readonly string[] Names = ["rx_sdr","hackrf_info", "hackrf_sweep", "hackrf_transfer", "hackrf_clock", "hackrf_operacake", "rtl_433", "AIS-catcher", "inspectrum", "satdump", "ft8-receive", "wsprd", "jt9", "gnuradio-companion", "SDR Console", "iio_info", "iio_attr", "iio_readdev", "xng", "js8-receive", "samedec"];
    readonly object receiverLock = new();
    ReceiverFamily inUse;
    TaskCompletionSource receiverReleased = new(TaskCreationOptions.RunContinuationsAsynchronously);

    public object[] Status() => Names.Select(name => Describe(name,Locate(name))).Concat(new[]{
        Describe("codec2",Path.Combine(AppContext.BaseDirectory,"tools","codec2","libcodec2.dll")),
        Describe("mpg123",Path.Combine(AppContext.BaseDirectory,"mpg123.dll")),
        Bundled("szip","satdump","szip.dll"),
        Describe("multimon-ng",Path.Combine(AppContext.BaseDirectory,"tools","flex","multimon-ng.exe")),
        Bundled("mt63-rx","mt63","mt63-rx.exe"),
        Bundled("rf95-drm","drm","rf95-drm.exe"),
        Bundled("nrsc5","nrsc5","nrsc5.exe"),
        Bundled("drm-fftw3","drm","libfftw3-3.dll"),
        Bundled("rf95-imbe","imbe","rf95-imbe.exe"),
        Bundled("rf95-ambe","ambe","rf95-ambe.exe"),
        Bundled("tetra-sdecoder","tetra","sdecoder.exe"),
        Bundled("tetra-cdecoder","tetra","cdecoder.exe")
    }).ToArray();

    static object Bundled(string name,string folder,string file) =>
        Describe(name,Path.Combine(AppContext.BaseDirectory,"tools",folder,file));

    static object Describe(string name,string? file)
    {
        bool available=File.Exists(file);
        string? fileVersion=null;
        if(available){
            try { fileVersion=FileVersionInfo.GetVersionInfo(file!).FileVersion?.Trim(); }
            catch(Exception ex) when(ex is IOException or UnauthorizedAccessException or System.ComponentModel.Win32Exception) {}
        }
        return new { name,available,directory=available?Path.GetDirectoryName(file):null,fileVersion };
    }

    public async Task<ToolResult> Hardware(string name, string[] arguments, TimeSpan timeout, CancellationToken cancellation)
    {
        await using var reservation = await Reserve(cancellation);
        return await Run(name, arguments, timeout, cancellation);
    }

    public async Task<IAsyncDisposable> Reserve(CancellationToken cancellation,bool wait=true,ReceiverFamily? receiver=null)
    {
        var required = receiver ?? (ReceiverFamily.HackRf | ReceiverFamily.Pluto);
        var deadline = Environment.TickCount64 + 2000;
        while (true)
        {
            Task pending;
            lock (receiverLock)
            {
                cancellation.ThrowIfCancellationRequested();
                if ((inUse & required) == 0)
                {
                    inUse |= required;
                    return new Reservation(this, required);
                }
                if (!wait) throw new ReceiverBusyException();
                pending = receiverReleased.Task;
            }
            var remaining = TimeSpan.FromMilliseconds(Math.Max(0, deadline - Environment.TickCount64));
            try { await pending.WaitAsync(remaining, cancellation); }
            catch (TimeoutException) { throw new InvalidOperationException("O SDR já está ocupado. Pause a varredura ou termine a captura."); }
        }
    }

    void Release(ReceiverFamily required)
    {
        lock (receiverLock)
        {
            inUse &= ~required;
            receiverReleased.SetResult();
            receiverReleased = new(TaskCreationOptions.RunContinuationsAsynchronously);
        }
    }

    sealed class Reservation(RadioTools tools, ReceiverFamily required) : IAsyncDisposable
    {
        public ValueTask DisposeAsync()
        {
            tools.Release(required);
            return ValueTask.CompletedTask;
        }
    }

    static Process Launch(string name, string[] arguments,string? workingDirectory=null)
    {
        var file = Locate(name) ?? throw new InvalidOperationException(name=="wsprd"
            ?"Motor WSPR ausente. Instale o WSJT-X ou copie a pasta bin dele para app/tools/wsjtx."
            :$"Ferramenta ausente: {name}. Use a pasta tools do aplicativo ou o PATH.");
        var info = new ProcessStartInfo(file)
        {
            UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true,
            WorkingDirectory = workingDirectory??Path.GetDirectoryName(file)
        };
        foreach (var argument in arguments) info.ArgumentList.Add(argument);
        return Process.Start(info) ?? throw new InvalidOperationException($"Falha ao iniciar {name}.");
    }

    public async Task<byte[]> RunBinary(string name, string[] arguments, int limit, TimeSpan timeout, CancellationToken cancellation)
    {
        using var process = Launch(name, arguments);
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        deadline.CancelAfter(timeout);
        var errorTask = process.StandardError.ReadToEndAsync(deadline.Token);
        var output = new byte[limit];
        try
        {
            var stream = process.StandardOutput.BaseStream;
            var total = 0;
            while (total < limit)
            {
                var read = await stream.ReadAsync(output.AsMemory(total), deadline.Token);
                if (read == 0) break;
                total += read;
            }
            var tail = new byte[1];
            if (await stream.ReadAsync(tail.AsMemory(), deadline.Token) != 0)
                throw new InvalidOperationException("O leitor I/Q retornou mais amostras que o solicitado.");
            await process.WaitForExitAsync(deadline.Token);
            var error = (await errorTask).Trim();
            if (process.ExitCode != 0)
                throw new InvalidOperationException(error.Length == 0 ? $"{name} encerrou com código {process.ExitCode}." : error[..Math.Min(error.Length, 1600)]);
            return output.AsSpan(0, total).ToArray();
        }
        catch (OperationCanceledException)
        {
            cancellation.ThrowIfCancellationRequested();
            throw new TimeoutException($"{name} excedeu o tempo de operação.");
        }
        finally
        {
            try { if (!process.HasExited) process.Kill(entireProcessTree: true); }
            catch (InvalidOperationException) { }
        }
    }

    public async Task Stream(string name, string[] arguments, Func<Stream, Action, CancellationToken, Task> read,
        TimeSpan idleTimeout, CancellationToken cancellation)
    {
        using var process = Launch(name, arguments);
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        void Progress() => deadline.CancelAfter(idleTimeout);
        Progress();
        var errorTask = DiagnosticTail(process.StandardError, deadline.Token);
        try
        {
            await read(process.StandardOutput.BaseStream, Progress, deadline.Token);
            await process.WaitForExitAsync(deadline.Token);
            var error = (await errorTask).Trim();
            if (process.ExitCode != 0)
                throw new InvalidOperationException(error.Length == 0 ? $"{name} encerrou com código {process.ExitCode}." : error[..Math.Min(error.Length, 1600)]);
        }
        catch (OperationCanceledException)
        {
            cancellation.ThrowIfCancellationRequested();
            throw new TimeoutException($"{name} ficou {idleTimeout.TotalSeconds:0} segundos sem progresso na recepção.");
        }
        finally
        {
            deadline.Cancel();
            if(name=="soapy-receive"&&!process.HasExited)
            {
                // Closing the pipe lets the helper deactivate RX and release the USB interface.
                process.StandardOutput.Close();
                using var grace=new CancellationTokenSource(1250);
                try { await process.WaitForExitAsync(grace.Token); }
                catch(OperationCanceledException) { }
            }
            try { if (!process.HasExited) process.Kill(entireProcessTree: true); }
            catch (InvalidOperationException) { }
            try { await errorTask; }
            catch (Exception ex) when (ex is IOException or OperationCanceledException) { }
        }
    }

    public async Task StreamHackRf(string[] arguments, Func<Stream, Action, CancellationToken, Task> read,
        TimeSpan idleTimeout, CancellationToken cancellation,Action<string>? observeDiagnostics=null)
    {
        if(remote is not null){
            await remote.Receive("hackrf_transfer",arguments,read,idleTimeout,cancellation,observeDiagnostics);
            return;
        }
        var name = $"rf95-iq-{Guid.NewGuid():N}";
        await using var pipe = new NamedPipeServerStream(name, PipeDirection.In, 1, PipeTransmissionMode.Byte,
            PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly, 262144, 0);
        using var process = Launch("hackrf_transfer", ["-r", @"\\.\pipe\" + name, ..arguments]);
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        void Progress() => deadline.CancelAfter(idleTimeout);
        Progress();
        using var startup = CancellationTokenSource.CreateLinkedTokenSource(deadline.Token);
        startup.CancelAfter(TimeSpan.FromSeconds(10));
        var diagnostics = DiagnosticTail(process.StandardError, deadline.Token, observeDiagnostics);
        var drain = process.StandardOutput.BaseStream.CopyToAsync(System.IO.Stream.Null, deadline.Token);
        var exit = process.WaitForExitAsync(deadline.Token);
        var connected = pipe.WaitForConnectionAsync(startup.Token);
        try
        {
            await Task.WhenAny(connected, exit);
            if (exit.IsCompletedSuccessfully && !connected.IsCompletedSuccessfully)
                throw new InvalidOperationException(await TransferError());
            await connected;
            Progress();
            await read(pipe, Progress, deadline.Token);
            await exit;
            await drain;
            if (process.ExitCode != 0) throw new InvalidOperationException(await TransferError());
            await diagnostics;
        }
        catch (OperationCanceledException)
        {
            cancellation.ThrowIfCancellationRequested();
            throw new TimeoutException("O HackRF não abriu o fluxo ou ficou " + idleTimeout.TotalSeconds + " segundos sem progresso na recepção.");
        }
        finally
        {
            deadline.Cancel();
            try { if (!process.HasExited) process.Kill(entireProcessTree: true); }
            catch (InvalidOperationException) { }
            try { await Task.WhenAll(connected,exit,drain,diagnostics); }
            catch (Exception ex) when (ex is IOException or OperationCanceledException) { }
        }

        async Task<string> TransferError()
        {
            var error = (await diagnostics).Trim();
            return error.Length > 0 ? error[..Math.Min(error.Length,1600)] :
                $"hackrf_transfer terminou sem entregar um fluxo I/Q válido (código {process.ExitCode}).";
        }
    }

    static async Task<string> DiagnosticTail(StreamReader reader, CancellationToken cancellation,Action<string>? observeLine=null)
    {
        const int limit=2400;
        var tail=new StringBuilder(limit);
        var line=observeLine is null?null:new StringBuilder();
        var lineOverflow=false;
        var buffer=new char[1024];
        int size;
        while((size=await reader.ReadAsync(buffer,cancellation))>0)
        {
            tail.Append(buffer,0,size);
            if(tail.Length>limit)tail.Remove(0,tail.Length-limit);
            if(line is null)continue;
            for(var i=0;i<size;i++)
            {
                var character=buffer[i];
                if(character=='\n')
                {
                    if(!lineOverflow)observeLine!(line.ToString());
                    line.Clear();
                    lineOverflow=false;
                }
                else if(line.Length<limit)line.Append(character);
                else lineOverflow=true;
            }
        }
        if(line is {Length:>0}&&!lineOverflow)observeLine!(line.ToString());
        return tail.ToString();
    }

    public async Task<ToolResult> Run(string name, string[] arguments, TimeSpan timeout, CancellationToken cancellation,string? workingDirectory=null)
    {
        if(remote is not null&&name.StartsWith("hackrf_",StringComparison.Ordinal)){
            if(name is not ("hackrf_info" or "hackrf_sweep"))
                throw new InvalidOperationException("Comando de acessório indisponível no modo HackRF via N100.");
            var bytes=await remote.Collect(name,arguments,4*1024*1024,timeout,cancellation);
            return new ToolResult(Encoding.UTF8.GetString(bytes),"N100 · SSH");
        }
        using var process = Launch(name, arguments,workingDirectory);
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        deadline.CancelAfter(timeout);
        var output = process.StandardOutput.ReadToEndAsync(deadline.Token);
        var diagnostics = process.StandardError.ReadToEndAsync(deadline.Token);
        try { await process.WaitForExitAsync(deadline.Token); }
        catch (OperationCanceledException)
        {
            try { if (!process.HasExited) process.Kill(entireProcessTree: true); }
            catch (InvalidOperationException) { }
            try { await Task.WhenAll(output, diagnostics); }
            catch (OperationCanceledException) { }
            cancellation.ThrowIfCancellationRequested();
            throw new TimeoutException($"{name} excedeu o tempo de operação.");
        }
        var text = await output;
        var message = (await diagnostics).Trim();
        var hackRfNoBoard = name == "hackrf_info" && process.ExitCode == 1 &&
            text.Split('\n').Any(line => line.Trim().Equals("No HackRF boards found.", StringComparison.OrdinalIgnoreCase));
        if (process.ExitCode != 0 && !hackRfNoBoard)
            throw new InvalidOperationException(string.IsNullOrWhiteSpace(message) ? $"{name} encerrou com código {process.ExitCode}." : message[..Math.Min(message.Length, 1200)]);
        return new ToolResult(text, message[..Math.Min(message.Length, 8000)]);
    }

    public bool Available(string name)=>Locate(name)!=null;
    static string? Locate(string name)
    {
        if (name == "nrsc5")
        {
            var executable = Path.Combine(AppContext.BaseDirectory, "tools", "nrsc5", "nrsc5.exe");
            return File.Exists(executable) ? executable : null;
        }
        if(name=="satdump-goes"){
            var folder=Path.Combine(AppContext.BaseDirectory,"tools","satdump");
            var executable=Path.Combine(folder,"satdump.exe");
            return File.Exists(executable)&&File.Exists(Path.Combine(folder,"pipelines","rf95_goes_cadu.json"))?executable:null;
        }
        if(name=="soapy-receive"){
            var binary=Path.Combine(AppContext.BaseDirectory,"tools","soapy","soapy-receive.exe");
            return File.Exists(binary)?binary:null;
        }
        if(name=="tsp"){
            var binary=Path.Combine(AppContext.BaseDirectory,"tools","tsduck","tsp.exe");
            return File.Exists(binary)?binary:null;
        }
        if (!Names.Contains(name, StringComparer.OrdinalIgnoreCase)) return null;
        if(name is "xng" or "js8-receive" or "samedec")
        {
            var engine=Path.Combine(AppContext.BaseDirectory,"tools",name=="js8-receive"?"js8":name,name+".exe");
            return File.Exists(engine)?engine:null;
        }
        var dirs = new[] { Path.Combine(AppContext.BaseDirectory, "tools"), Path.Combine(AppContext.BaseDirectory, "tools", "hackrf"),
            Path.Combine(AppContext.BaseDirectory, "tools", "libiio"), Path.Combine(AppContext.BaseDirectory, "tools", "ais"), Path.Combine(AppContext.BaseDirectory, "tools", "satdump") }
            .Concat((Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator))
            .Where(Path.IsPathFullyQualified);
        if (name.StartsWith("hackrf_",StringComparison.Ordinal))
        {
            var prefix = Environment.GetEnvironmentVariable("CONDA_PREFIX");
            if (!string.IsNullOrEmpty(prefix) && Path.IsPathFullyQualified(prefix))
                dirs = dirs.Append(Path.Combine(prefix, "Library", "bin"));
            var profile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            if (!string.IsNullOrEmpty(profile))
                dirs = dirs.Append(Path.Combine(profile, "radioconda", "Library", "bin"));
        }
        if(name is "wsprd" or "jt9")
        {
            var programFiles=Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            var systemRoot=Path.GetPathRoot(Environment.SystemDirectory)!;
            dirs=dirs.Prepend(Path.Combine(AppContext.BaseDirectory,"tools","wsjtx","bin"))
                .Prepend(Path.Combine(AppContext.BaseDirectory,"tools","wsjtx"))
                .Append(Path.Combine(programFiles,"WSJT-X","bin"))
                .Append(Path.Combine(programFiles,"wsjtx","bin"))
                .Append(Path.Combine(systemRoot,"WSJTX","bin"))
                .Append(Path.Combine(systemRoot,"WSJT","WSJTX","bin"));
        }
        return dirs.Select(dir => Path.Combine(dir, $"{name}.exe")).FirstOrDefault(File.Exists);
    }
}

sealed record ToolResult(string Output, string Diagnostics);



