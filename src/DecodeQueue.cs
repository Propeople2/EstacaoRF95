using System.Text.Json;

sealed record QueueRequest(string CaptureId, string Kind, DateTimeOffset? Due, string? Pipeline=null,Guid? ParentJobId=null);
sealed record ScheduledRx(string Source,long Frequency,int Rate,int Milliseconds,int Lna,int Vga,
    string? GainMode,int? GainDb,string? Antenna,DateTimeOffset? Deadline=null,int? SegmentSeconds=null,string? Label=null,string? Serial=null,bool Diagnostics=false);
sealed record ScheduleRequest(ScheduledRx? Receiver,DateTimeOffset? Due);
sealed record DecodeJob(Guid Id, Guid CaptureId, string Kind, long Frequency, DateTimeOffset Created,
    DateTimeOffset Due, string State, string? Error=null, JsonElement? Result=null, string? Pipeline=null,
    ScheduledRx? Receiver=null,Guid? ParentJobId=null,Guid? RetryOf=null,bool RecoveredAfterRestart=false,
    string? ProcessedByVersion=null,DateTimeOffset? LastRunUtc=null,string? ArchiveRecovery=null,int? SatelliteImageCount=null);
sealed class ReceiverBusyException() : InvalidOperationException("O receptor está reservado por outra operação.");

sealed class DecodeQueue
{
    readonly string directory;
    readonly string? release;
    readonly Func<DecodeJob,CancellationToken,Task<JsonElement>> decode;
    readonly object gate=new();
    readonly Dictionary<Guid,DecodeJob> jobs=new();
    readonly Dictionary<Guid,CancellationTokenSource> running=new();
    public int InterruptedWrites {get; private set;}
    public int UnreadableEntries {get; private set;}

    public DecodeQueue(string directory,string? release,Func<DecodeJob,CancellationToken,Task<JsonElement>> decode)
    {
        this.directory=directory;
        this.release=release;
        this.decode=decode;
        if(!Directory.Exists(directory))return;
        foreach(var pending in Directory.EnumerateFiles(directory,"*.new"))
        {
            var parts=Path.GetFileName(pending).Split('.');
            if(parts.Length is 3 or 4 && parts[1]=="json" && Guid.TryParseExact(parts[0],"N",out _) &&
               (parts.Length==3 || Guid.TryParseExact(parts[2],"N",out _))) InterruptedWrites++;
        }
        foreach(var file in Directory.EnumerateFiles(directory,"*.json"))
        {
            if(!Guid.TryParseExact(Path.GetFileNameWithoutExtension(file),"N",out var id))continue;
            try
            {
                var job=JsonSerializer.Deserialize<DecodeJob>(File.ReadAllText(file));
                if(job?.Id==id)
                    jobs[id]=job.State=="running"?job with {State="waiting",Error=null,Result=null,
                        RecoveredAfterRestart=true}:job;
                else UnreadableEntries++;
            }
            catch(Exception error) when(error is IOException or UnauthorizedAccessException or JsonException) { UnreadableEntries++; }
        }
    }

    public DecodeJob[] List()
    {
        lock(gate)
            return jobs.Values.OrderByDescending(job=>job.Created)
                .Select(job=>job with {SatelliteImageCount=CountSatelliteImages(job),Result=null}).ToArray();
    }

    static int? CountSatelliteImages(DecodeJob job) =>
        job.Kind=="satellite" && job.State=="complete" && job.Result is {ValueKind:JsonValueKind.Object} result &&
        result.TryGetProperty("files",out var files) && files.ValueKind==JsonValueKind.Array
            ? files.GetArrayLength() : null;

    public DecodeJob? Find(Guid id)
    {
        lock(gate)return jobs.GetValueOrDefault(id);
    }

    public DecodeJob Add(Guid captureId, string kind, DateTimeOffset? due, long frequency, string? pipeline=null,
        ScheduledRx? receiver=null,Guid? parentJobId=null)
    {
        lock(gate)
        {
            var now=DateTimeOffset.UtcNow;
            var job=new DecodeJob(Guid.NewGuid(),captureId,kind,frequency,now,
                due?.ToUniversalTime()??now,"waiting",Pipeline:pipeline,Receiver:receiver,ParentJobId:parentJobId);
            Save(job);
            return job;
        }
    }

    public bool Cancel(Guid id)
    {
        lock(gate)
        {
            if(!jobs.TryGetValue(id,out var job)||job.State is not ("waiting" or "running"))return false;
            Save(job with {State="cancelled"});
            if(running.TryGetValue(id,out var active))active.Cancel();
            return true;
        }
    }

    public DecodeJob? RetryOffline(Guid id)
    {
        lock(gate)
        {
            if(!jobs.TryGetValue(id,out var prior)||prior.Kind=="receive"||prior.State is not ("failed" or "cancelled" or "conflict"))
                return null;
            var existing=jobs.Values.FirstOrDefault(job=>job.RetryOf==id);
            if(existing is not null)return existing;
            if(prior.Error?.StartsWith("Falha ao atualizar a fila em disco:",StringComparison.Ordinal)==true)Save(prior);
            var now=DateTimeOffset.UtcNow;
            var retry=new DecodeJob(Guid.NewGuid(),prior.CaptureId,prior.Kind,prior.Frequency,now,now,"waiting",
                Pipeline:prior.Pipeline,ParentJobId:id,RetryOf:id);
            Save(retry);
            return retry;
        }
    }

    public async Task Work(CancellationToken shutdown,bool receiver=false)
    {
        using var timer=new PeriodicTimer(TimeSpan.FromMilliseconds(750));
        try
        {
            do
            {
                DecodeJob? job;
                CancellationTokenSource operation;
                lock(gate)
                {
                    job=jobs.Values.Where(item=>item.State=="waiting"&&item.Due<=DateTimeOffset.UtcNow&&
                        (item.Kind=="receive")==receiver)
                        .OrderBy(item=>item.Due).ThenBy(item=>item.Created).FirstOrDefault();
                    if(job is null)continue;
                    job=job with {State="running",ProcessedByVersion=release,LastRunUtc=DateTimeOffset.UtcNow};
                    if(!SaveForWorker(job))continue;
                    operation=CancellationTokenSource.CreateLinkedTokenSource(shutdown);
                    running[job.Id]=operation;
                }
                var finished=job;
                try
                {
                    var result=await decode(job,operation.Token);
                    finished=job with {State="complete",Result=result};
                }
                catch(OperationCanceledException)
                {
                    finished=job with {State=shutdown.IsCancellationRequested?"waiting":"cancelled",
                        RecoveredAfterRestart=job.RecoveredAfterRestart||shutdown.IsCancellationRequested};
                }
                catch(ReceiverBusyException error)
                {
                    finished=job with {State="conflict",Error=error.Message};
                }
                catch(Exception error) when(error is IOException or InvalidOperationException or TimeoutException or UnauthorizedAccessException or
                    JsonException or FormatException or System.ComponentModel.Win32Exception)
                {
                    finished=job with {State="failed",Error=error.Message[..Math.Min(1600,error.Message.Length)]};
                }
                finally
                {
                    lock(gate)
                    {
                        try
                        {
                            if(jobs[job.Id].State!="cancelled")SaveForWorker(finished);
                        }
                        finally
                        {
                            running.Remove(job.Id);
                            operation.Dispose();
                        }
                    }
                }
            } while(await timer.WaitForNextTickAsync(shutdown));
        }
        catch(OperationCanceledException) when(shutdown.IsCancellationRequested) { }
    }

    bool SaveForWorker(DecodeJob job)
    {
        try { Save(job);return true; }
        catch(Exception error) when(error is IOException or UnauthorizedAccessException)
        {
            jobs[job.Id]=job with {State="failed",Result=null,Error="Falha ao atualizar a fila em disco: "+error.Message};
            return false;
        }
    }

    void Save(DecodeJob job)
    {
        Directory.CreateDirectory(directory);
        var destination=Path.Combine(directory,job.Id.ToString("N")+".json");
        var temporary=destination+"."+Guid.NewGuid().ToString("N")+".new";
        var owned=false;
        try
        {
            using(var stream=new FileStream(temporary,FileMode.CreateNew,FileAccess.Write,FileShare.None))
            {
                owned=true;
                JsonSerializer.Serialize(stream,job);
                stream.Flush(flushToDisk:true);
            }
            File.Move(temporary,destination,true);
            owned=false;
            jobs[job.Id]=job;
        }
        finally
        {
            if(owned)File.Delete(temporary);
        }
    }
}
