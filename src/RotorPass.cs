using System.Globalization;
using System.Net;
using System.Net.Sockets;
using System.Text;

sealed record RotorPoint(DateTimeOffset Utc,double Azimuth,double Elevation);
sealed record RotorCourse(double AzMin,double AzMax,double ElMin,double ElMax,double AzSpeed,double ElSpeed);
sealed record RotorPassRequest(int Port,bool Armed,string? Satellite,RotorCourse? Limits,RotorPoint[]? Path);
sealed record RotorPassStatus(Guid Id,string State,string Satellite,DateTimeOffset StartUtc,DateTimeOffset EndUtc,
    int Readings,RotorPoint? Position,string? Detail,bool? StopConfirmed=null);

sealed class RotorPass(CancellationToken shutdown)
{
    readonly object gate=new();
    readonly List<RotorPoint> readings=[];
    RotorPassStatus? latest;
    CancellationTokenSource? stop;
    long lease;
    Task run=Task.CompletedTask;

    public RotorPassStatus? Status {get {lock(gate)return latest;}}
    public Task Completion {get {lock(gate)return run;}}

    public RotorPassStatus Start(RotorPassRequest request)
    {
        var now=DateTimeOffset.UtcNow;
        if(!request.Armed||request.Port is <1024 or >65535||request.Satellite is not {Length:>0 and <=100}||
            request.Limits is not { } limits||request.Path is not {Length:>=2 and <=2000} path||
            !ValidCourse(limits)||path.Any(point=>point is null||point.Utc.Offset!=TimeSpan.Zero||!Inside(limits,point)))
            throw new ArgumentException("Confira o plano UTC, o curso, a porta local e a autorização para armar.");
        var first=path[0].Utc;
        if(first<now.AddSeconds(-2)||first>now.AddSeconds(60)||path[^1].Utc<=now||
            (path[^1].Utc-first).TotalHours>2)
            throw new ArgumentException("Arme até 60 s antes do início e use uma passagem próxima de até duas horas.");
        for(var i=1;i<path.Length;i++)
        {
            var seconds=(path[i].Utc-path[i-1].Utc).TotalSeconds;
            if(seconds<=0||seconds>60||Math.Abs(path[i].Azimuth-path[i-1].Azimuth)>limits.AzSpeed*seconds||
                Math.Abs(path[i].Elevation-path[i-1].Elevation)>limits.ElSpeed*seconds)
                throw new ArgumentException("O plano tem lacuna, ordenação ou velocidade incompatível com o curso.");
        }
        lock(gate)
        {
            if(stop is not null)throw new InvalidOperationException("Já existe uma passagem armada.");
            var control=CancellationTokenSource.CreateLinkedTokenSource(shutdown);
            var status=new RotorPassStatus(Guid.NewGuid(),"armed",request.Satellite,first,path[^1].Utc,0,null,null);
            stop=control;
            readings.Clear();
            latest=status;
            lease=Environment.TickCount64+5000;
            run=Task.Run(()=>Track(request.Port,path,limits,control));
            return status;
        }
    }

    public bool Renew(Guid id)
    {
        lock(gate)
        {
            if(latest?.Id!=id||stop is null||stop.IsCancellationRequested||Expired())return false;
            lease=Environment.TickCount64+5000;
            return true;
        }
    }

    public RotorPassStatus? Stop()
    {
        lock(gate)
        {
            if(stop is null)return latest;
            latest=latest! with {State="stopping"};
            stop.Cancel();
            return latest;
        }
    }

    public string? Feedback(Guid id)
    {
        lock(gate)
        {
            if(latest?.Id!=id||readings.Count==0)return null;
            return "utc,azimuth,elevation\n"+string.Concat(readings.Select(point=>FormattableString.Invariant(
                $"{point.Utc:yyyy-MM-ddTHH:mm:ss.fffZ},{point.Azimuth:F6},{point.Elevation:F6}\n")));
        }
    }

    bool Expired()=>Environment.TickCount64>=lease;

    static bool ValidCourse(RotorCourse c)=>c.AzMin>=-360&&c.AzMax<=720&&c.AzMax>c.AzMin&&c.AzMax-c.AzMin<=720&&
        c.ElMin>=0&&c.ElMax<=180&&c.ElMax>c.ElMin&&c.AzSpeed>0&&c.AzSpeed<=180&&c.ElSpeed>0&&c.ElSpeed<=180;
    static bool Inside(RotorCourse c,RotorPoint p)=>p.Azimuth>=c.AzMin&&p.Azimuth<=c.AzMax&&
        p.Elevation>=c.ElMin&&p.Elevation<=c.ElMax;
    static bool Near(RotorPoint position,RotorPoint target,double limit)=>
        Math.Abs(position.Azimuth-target.Azimuth)<=limit&&Math.Abs(position.Elevation-target.Elevation)<=limit;

    async Task Track(int port,RotorPoint[] path,RotorCourse course,CancellationTokenSource control)
    {
        var token=control.Token;
        var state="complete";
        string? detail=null;
        bool attempted=false;
        bool? stopped=null;
        try
        {
            using var client=new TcpClient();
            await WithTimeout(ct=>client.ConnectAsync(IPAddress.Loopback,port,ct).AsTask(),token);
            var stream=client.GetStream();
            while(DateTimeOffset.UtcNow<path[0].Utc)
            {
                EnsureActive(token);
                await Task.Delay(100,token);
            }
            var position=await ReadPosition(stream,token);
            var now=DateTimeOffset.UtcNow;
            if(now>=path[^1].Utc)throw new IOException("A janela terminou antes do primeiro comando.");
            var index=0;
            if(!Inside(course,position)||!Near(position,Target(path,now,ref index),5))
                throw new IOException("A posição lida precisa estar dentro do curso e a até 5° do primeiro alvo.");
            RotorPoint? previous=null;
            while((now=DateTimeOffset.UtcNow)<path[^1].Utc)
            {
                EnsureActive(token);
                var target=Target(path,now,ref index);
                if(previous is not null&&(now<=previous.Utc||(now-previous.Utc).TotalSeconds>4||!Near(position,previous,12)))
                    throw new IOException("A resposta do rotador ficou atrasada ou se afastou mais de 12° do alvo anterior.");
                attempted=true;
                await Send(stream,FormattableString.Invariant($"P {target.Azimuth:F6} {target.Elevation:F6}"),token);
                position=await ReadPosition(stream,token);
                if(!Inside(course,position))throw new IOException("O rotador reportou uma posição fora do curso.");
                lock(gate)
                {
                    if(readings.Count==0||position.Utc>readings[^1].Utc)readings.Add(position);
                    if(!token.IsCancellationRequested)latest=latest! with {State="tracking",Readings=readings.Count,Position=position};
                }
                previous=target;
                await Task.Delay(1000,token);
            }
        }
        catch(OperationCanceledException) when(token.IsCancellationRequested){state="stopped";detail="Parada solicitada.";}
        catch(OperationCanceledException){state="failed";detail="O Hamlib não respondeu em 1,5 s.";}
        catch(Exception error) when(error is IOException or SocketException)
        {
            state="failed";detail=error is SocketException?"Não foi possível comunicar com o Hamlib local.":error.Message;
        }
        finally
        {
            if(attempted)
            {
                try
                {
                    using var client=new TcpClient();
                    await WithTimeout(ct=>client.ConnectAsync(IPAddress.Loopback,port,ct).AsTask(),CancellationToken.None);
                    await Send(client.GetStream(),"S",CancellationToken.None);
                    stopped=true;
                }
                catch(Exception error) when(error is IOException or SocketException or OperationCanceledException)
                {
                    state="failed";
                    detail=(detail is null?"":detail+" ")+"O Hamlib não confirmou a parada do rotador.";
                    stopped=false;
                }
            }
            lock(gate)
            {
                latest=latest! with {State=state,Detail=detail,StopConfirmed=stopped,Readings=readings.Count};
                stop=null;
                control.Dispose();
            }
        }
    }

    void EnsureActive(CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        lock(gate)if(Expired())throw new IOException("O painel parou de renovar a autorização do rotador.");
    }

    static RotorPoint Target(RotorPoint[] path,DateTimeOffset now,ref int index)
    {
        while(index<path.Length-2&&now>path[index+1].Utc)index++;
        var a=path[index];
        var b=path[index+1];
        var fraction=Math.Clamp((now-a.Utc).TotalSeconds/(b.Utc-a.Utc).TotalSeconds,0,1);
        return new RotorPoint(now,a.Azimuth+fraction*(b.Azimuth-a.Azimuth),a.Elevation+fraction*(b.Elevation-a.Elevation));
    }

    static async Task WithTimeout(Func<CancellationToken,Task> operation,CancellationToken token)
    {
        using var timeout=CancellationTokenSource.CreateLinkedTokenSource(token);
        timeout.CancelAfter(TimeSpan.FromMilliseconds(1500));
        await operation(timeout.Token);
    }

    static async Task Send(NetworkStream stream,string command,CancellationToken token)
    {
        await WithTimeout(async ct=>{
            await stream.WriteAsync(Encoding.ASCII.GetBytes(command+"\n"),ct);
            if(await Line(stream,ct)!="RPRT 0")throw new IOException("O Hamlib recusou o comando "+command.Split(' ')[0]+".");
        },token);
    }

    static async Task<RotorPoint> ReadPosition(NetworkStream stream,CancellationToken token)
    {
        double azimuth=0,elevation=0;
        await WithTimeout(async ct=>{
            await stream.WriteAsync("p\n"u8.ToArray(),ct);
            if(!double.TryParse(await Line(stream,ct),NumberStyles.Float,CultureInfo.InvariantCulture,out azimuth)||
                !double.TryParse(await Line(stream,ct),NumberStyles.Float,CultureInfo.InvariantCulture,out elevation)||
                !double.IsFinite(azimuth)||!double.IsFinite(elevation))
                throw new IOException("O Hamlib não retornou uma posição válida.");
        },token);
        return new RotorPoint(DateTimeOffset.FromUnixTimeMilliseconds(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()),azimuth,elevation);
    }

    static async Task<string> Line(NetworkStream stream,CancellationToken token)
    {
        var byteBuffer=new byte[1];
        var text=new StringBuilder();
        while(text.Length<128)
        {
            if(await stream.ReadAsync(byteBuffer,token)==0)throw new IOException("O Hamlib encerrou a conexão.");
            if(byteBuffer[0]=='\n')return text.ToString().TrimEnd('\r');
            text.Append((char)byteBuffer[0]);
        }
        throw new IOException("Resposta do Hamlib acima do limite.");
    }
}
