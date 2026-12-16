using System.Buffers.Binary;
using System.Net;
using System.Net.Sockets;

sealed record RtlTcpCapture(int Port, int Frequency, int Rate, int Milliseconds);
sealed record RtlTcpSample(byte[] IQ, uint Tuner, uint GainSteps, DateTimeOffset ReadAt);
sealed record RtlTcpHeader(uint Tuner,uint GainSteps,DateTimeOffset ReadAt);
sealed record RtlTune(Guid Session,int Frequency);
sealed class RtlDial(int frequency)
{
    public Guid Session {get;}=Guid.NewGuid();
    public volatile int Target=frequency;
}

static class RtlTcpReceiver
{
    public static bool IsSupported(RtlTcpCapture request) =>
        request.Port is >= 1024 and <= 65535 &&
        request.Frequency is >= 24_000_000 and <= 1_766_000_000 &&
        request.Rate is 240_000 or 960_000 or 1_440_000 or 2_048_000 or 2_400_000 &&
        request.Milliseconds is >= 100 and <= 2000;

    public static Task<RtlTcpSample> Capture(RtlTcpCapture request,CancellationToken cancellation)=>
        Receive(request,async (stream,header,deadline) =>
        {
            var samples=new byte[(int)((long)request.Rate*request.Milliseconds/1000)*2];
            await stream.ReadExactlyAsync(samples,deadline.Token);
            for(var i=0;i<samples.Length;i++)samples[i]^=0x80;
            return new RtlTcpSample(samples,header.Tuner,header.GainSteps,header.ReadAt);
        },cancellation);

    public static Task<bool> Listen(RtlTcpCapture request,Func<RtlTcpHeader,Task> opened,
        Func<ReadOnlyMemory<byte>,CancellationToken,Task> emit,CancellationToken cancellation,RtlDial? dial=null)=>
        Receive(request,async (stream,header,deadline) =>
        {
            deadline.CancelAfter(TimeSpan.FromSeconds(10));
            await opened(header);
            if(dial!=null)
            {
                // Opt-in framing: little-endian center Hz followed by 100 ms of signed I/Q.
                var frame=new byte[4+request.Rate/5];
                var center=request.Frequency;
                var command=new byte[5];
                command[0]=0x01;
                while(true)
                {
                    var target=dial.Target;
                    if(target!=center)
                    {
                        BinaryPrimitives.WriteInt32BigEndian(command.AsSpan(1),target);
                        await stream.WriteAsync(command,deadline.Token);
                        await Settle(stream,request.Rate,deadline.Token);
                        center=target;
                        deadline.CancelAfter(TimeSpan.FromSeconds(10));
                        continue;
                    }
                    await stream.ReadExactlyAsync(frame.AsMemory(4),deadline.Token);
                    deadline.CancelAfter(TimeSpan.FromSeconds(10));
                    if(center!=dial.Target)continue;
                    BinaryPrimitives.WriteInt32LittleEndian(frame,center);
                    for(int i=4;i<frame.Length;i++)frame[i]^=0x80;
                    await emit(frame,deadline.Token);
                }
            }
            var buffer=new byte[65536];
            var carry=0;
            int received;
            while((received=await stream.ReadAsync(buffer.AsMemory(carry),deadline.Token))>0)
            {
                deadline.CancelAfter(TimeSpan.FromSeconds(10));
                var available=received+carry;
                var complete=available&~1;
                for(var i=0;i<complete;i++)buffer[i]^=0x80;
                if(complete>0)await emit(buffer.AsMemory(0,complete),deadline.Token);
                carry=available-complete;
                if(carry>0)buffer[0]=buffer[complete];
            }
            return true;
        },cancellation);

    static async Task Settle(NetworkStream stream,int rate,CancellationToken cancellation)
    {
        // rtl_tcp has no acknowledgement or buffer-flush command.
        var settling=new byte[65536];
        var remaining=Math.Max(1_048_576,rate)&~1;
        while(remaining>0)
        {
            var length=Math.Min(remaining,settling.Length);
            await stream.ReadExactlyAsync(settling.AsMemory(0,length),cancellation);
            remaining-=length;
        }
    }

    static async Task<T> Receive<T>(RtlTcpCapture request,
        Func<NetworkStream,RtlTcpHeader,CancellationTokenSource,Task<T>> read,CancellationToken cancellation)
    {
        using var deadline=CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        deadline.CancelAfter(TimeSpan.FromSeconds(10));
        using var client=new TcpClient(AddressFamily.InterNetwork) {NoDelay=true};
        try
        {
            await client.ConnectAsync(IPAddress.Loopback,request.Port,deadline.Token);
            await using var stream=client.GetStream();
            var header=new byte[12];
            await stream.ReadExactlyAsync(header,deadline.Token);
            if(!header.AsSpan(0,4).SequenceEqual("RTL0"u8))
                throw new IOException("A porta respondeu, mas não apresentou o cabeçalho RTL0.");

            var commands=new byte[10];
            commands[0]=0x02;
            BinaryPrimitives.WriteUInt32BigEndian(commands.AsSpan(1,4),(uint)request.Rate);
            commands[5]=0x01;
            BinaryPrimitives.WriteUInt32BigEndian(commands.AsSpan(6,4),(uint)request.Frequency);
            await stream.WriteAsync(commands,deadline.Token);

            await Settle(stream,request.Rate,deadline.Token);

            var settings=new RtlTcpHeader(BinaryPrimitives.ReadUInt32BigEndian(header.AsSpan(4,4)),
                BinaryPrimitives.ReadUInt32BigEndian(header.AsSpan(8,4)),DateTimeOffset.UtcNow);
            return await read(stream,settings,deadline);
        }
        catch(OperationCanceledException) when(!cancellation.IsCancellationRequested)
        {
            throw new TimeoutException("O rtl_tcp não entregou a captura completa em 10 segundos.");
        }
        catch(SocketException error)
        {
            throw new IOException("Falha na conexão rtl_tcp em 127.0.0.1:"+request.Port+". Verifique a ponte local.",error);
        }
        catch(EndOfStreamException error)
        {
            throw new IOException("O rtl_tcp encerrou antes de entregar todas as amostras.",error);
        }
    }
}
