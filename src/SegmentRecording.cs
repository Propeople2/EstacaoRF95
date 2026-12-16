using System.Diagnostics;

sealed record SegmentRequest(long Frequency,int Rate,int Lna,int Vga,int Seconds,string? Antenna,string? Serial=null,bool Diagnostics=false);
sealed record SegmentStatus(Guid Id,string State,long Frequency,int Rate,long TargetBytes,long SavedBytes,int Segments,string? Detail);

sealed class SegmentThroughput
{
    long firstRead, lastRead, lastSave, firstBytes, receivedBytes;
    double maxReadIntervalMs;
    int reads;

    public void Received(int bytes)
    {
        var tick=Stopwatch.GetTimestamp();
        if(reads++==0)
        {
            firstRead=tick;
            firstBytes=bytes;
        }
        else
            maxReadIntervalMs=Math.Max(maxReadIntervalMs,Stopwatch.GetElapsedTime(lastRead,tick).TotalMilliseconds);
        receivedBytes+=bytes;
        lastRead=tick;
    }

    public void Saved() => lastSave=Stopwatch.GetTimestamp();

    public object Snapshot(long expectedBytes,long savedBytes)
    {
        var readSeconds=reads>1?Stopwatch.GetElapsedTime(firstRead,lastRead).TotalSeconds:0;
        var savedSeconds=savedBytes>0?Stopwatch.GetElapsedTime(firstRead,lastSave).TotalSeconds:0;
        return new {
            receivedBytes, savedBytes, reads, receivedPairs=receivedBytes/2,
            sampleDeficitPairs=Math.Max(0,expectedBytes/2-receivedBytes/2),
            unarchivedPairs=Math.Max(0,(receivedBytes-savedBytes)/2),trailingBytes=receivedBytes%2,
            readWindowBytes=receivedBytes-firstBytes,
            readWindowSeconds=readSeconds>0?(double?)readSeconds:null,
            readBytesPerSecond=readSeconds>0?(receivedBytes-firstBytes)/readSeconds:(double?)null,
            saveWindowSeconds=savedSeconds>0?(double?)savedSeconds:null,
            savedBytesPerSecond=savedSeconds>0?savedBytes/savedSeconds:(double?)null,
            maxReadIntervalMs=reads>1?(double?)maxReadIntervalMs:null
        };
    }
}

sealed class SegmentRecording(CancellationToken shutdown)
{
    readonly object gate=new();
    SegmentStatus? latest;
    CancellationTokenSource? stop;

    public SegmentStatus? Status {get {lock(gate)return latest;}}

    public SegmentStatus? Start(SegmentRequest request,Func<SegmentStatus,CancellationToken,Task> record)
    {
        lock(gate)
        {
            if(stop is not null)return null;
            var initial=new SegmentStatus(Guid.NewGuid(),"recording",request.Frequency,request.Rate,
                (long)request.Rate*request.Seconds*2,0,0,null);
            var cancellation=CancellationTokenSource.CreateLinkedTokenSource(shutdown);
            latest=initial;
            stop=cancellation;
            _=Task.Run(async ()=>
            {
                string state,message;
                try
                {
                    await record(initial,cancellation.Token);
                    state="complete";
                    message="Gravação concluída.";
                }
                catch(OperationCanceledException) when(cancellation.IsCancellationRequested)
                {
                    state="stopped";
                    message="Gravação interrompida.";
                }
                catch(Exception error)
                {
                    state="failed";
                    message=error.Message;
                }
                lock(gate)
                {
                    latest=latest! with {State=state,Detail=message};
                    stop=null;
                    cancellation.Dispose();
                }
            });
            return initial;
        }
    }

    public bool Stop(Guid id)
    {
        lock(gate)
        {
            if(stop is null||latest?.Id!=id)return false;
            latest=latest with {State="stopping"};
            _=stop.CancelAsync();
            return true;
        }
    }

    public void Saved(long bytes)
    {
        lock(gate)latest=latest! with {SavedBytes=latest.SavedBytes+bytes,Segments=latest.Segments+1};
    }
}
