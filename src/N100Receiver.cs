using System.Buffers.Binary;
using System.Diagnostics;
using System.Text;
using System.Text.Json;

sealed class N100Receiver : IDisposable
{
    Process ssh=null!;
    Stream input=null!,output=null!;
    volatile bool broken=true;
    public bool Online=>!broken&&ssh is {HasExited:false};
    void Start()
    {
        throw new NotSupportedException("N100 indisponível nesta edição.");

    }
    public async Task Ready(CancellationToken cancellation=default)
    {
        if(Online)return;
        Dispose();
        Start();
        using var limit=CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        limit.CancelAfter(TimeSpan.FromMinutes(2));
        try{
        var frame=new Frames(output,null);
        var kind=await frame.Next(limit.Token);
        if(kind=='B'){
            Console.WriteLine("N100 · preparando os três pacotes RX temporários do portátil.");
            foreach(var (name,hash) in new[]{
                ("hackrf.deb","4e6636cc017cef6830b07c08fcfec66ca8a058ccf4ac642506a6a0a1f0e2c24a"),
                ("libhackrf0.deb","f505e81958cdbeebe0195b729a5b0c3b09c50107f3d5f11ddbc367172f139a38"),
                ("fft.deb","07d67e30d98e41e00ce9edcfd885e0ba7f4fe99fcf390f84726a69144b17cf2b")}){
                var path=Path.Combine(AppContext.BaseDirectory,"n100",name);
                if(!File.Exists(path)||new FileInfo(path).Length>4000000)throw new IOException("Pacote ausente ou inválido: "+name);
                var bytes=await File.ReadAllBytesAsync(path,limit.Token);
                if(!Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(bytes)).Equals(hash,StringComparison.OrdinalIgnoreCase))
                    throw new IOException("Falha de integridade do pacote "+name);
                var length=new byte[4];
                BinaryPrimitives.WriteInt32BigEndian(length,bytes.Length);
                await input.WriteAsync(length,limit.Token);
                await input.WriteAsync(bytes,limit.Token);
            }
            await input.FlushAsync(limit.Token);
            kind=await frame.Next(limit.Token);
        }
        if(kind!='R')throw new IOException(kind=='E'?frame.Message:"Resposta inválida do N100.");
        broken=false;
        }catch{Dispose();throw;}
    }
    public async Task Receive(string name,string[] args,Func<Stream,Action,CancellationToken,Task> read,
        TimeSpan timeout,CancellationToken cancellation,Action<string>? diagnostic=null)
    {
        if(!Online)throw new IOException("SSH encerrado. Use Reconectar N100 em Equipamento.");
        using var limit=CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        void Progress()=>limit.CancelAfter(timeout);
        Progress();
        var frames=new Frames(output,diagnostic);
        try{
            await input.WriteAsync(Encoding.ASCII.GetBytes(JsonSerializer.Serialize(new object[]{name,args})+"\n"),limit.Token);
            await input.FlushAsync(limit.Token);
            await read(frames,Progress,limit.Token);
        }
        catch(OperationCanceledException) when(!cancellation.IsCancellationRequested){
            throw new TimeoutException("N100 sem progresso na recepção.");
        }
        finally{
            if(!frames.Done){
                try{
                    using var stop=new CancellationTokenSource(TimeSpan.FromSeconds(4));
                    await input.WriteAsync("!"u8.ToArray(),stop.Token);
                    await input.FlushAsync(stop.Token);
                    while(!frames.Done)await frames.Next(stop.Token);
                }catch{broken=true;input.Close();}
            }
        }
    }
    public async Task<byte[]> Collect(string name,string[] args,int maximum,TimeSpan timeout,CancellationToken token){
        using var memory=new MemoryStream();
        await Receive(name,args,async (s,_,ct)=>{
            byte[] buffer=new byte[65536];
            int n;
            while((n=await s.ReadAsync(buffer,ct))>0){
                if(memory.Length+n>maximum)throw new IOException("Resposta maior que o solicitado no N100.");
                memory.Write(buffer,0,n);
            }
        },timeout,token);
        return memory.ToArray();
    }
    public void Dispose(){
        broken=true;
        if(ssh is null)return;
        try{
            input?.Close();
            if(!ssh.WaitForExit(3000))ssh.Kill(true);
        }catch(InvalidOperationException){}
        finally{ssh.Dispose();ssh=null!;}
    }
    sealed class Frames(Stream source,Action<string>? diagnostic):Stream
    {
        readonly byte[] header=new byte[5],payload=new byte[65536];
        readonly StringBuilder tail=new();
        int pos,length,headerRead,payloadRead;
        public bool Done{get;private set;}
        public string Message=>Encoding.UTF8.GetString(payload,0,length);
        public async Task<char> Next(CancellationToken ct){
            while(headerRead<5){
                int n=await source.ReadAsync(header.AsMemory(headerRead),ct);
                if(n==0)throw new EndOfStreamException("Conexão SSH encerrada. Confira o terminal do N100.");
                headerRead+=n;
            }
            length=BinaryPrimitives.ReadInt32BigEndian(header.AsSpan(1));
            if(length<0||length>payload.Length)throw new IOException("Bloco inválido do N100.");
            while(payloadRead<length){
                int n=await source.ReadAsync(payload.AsMemory(payloadRead,length-payloadRead),ct);
                if(n==0)throw new EndOfStreamException("Bloco I/Q interrompido no N100.");
                payloadRead+=n;
            }
            pos=headerRead=payloadRead=0;
            var kind=(char)header[0];
            Done=kind is 'F' or 'E';
            // Also consume reports while draining a cancelled stream.
            if(kind=='L'){
                foreach(char ch in Message){
                    if(ch=='\n'||ch=='\r'){
                        if(tail.Length>0)diagnostic?.Invoke(tail.ToString().Trim());
                        tail.Clear();
                    }
                    else if(tail.Length<2048)tail.Append(ch);
                }
            }
            if(Done&&tail.Length>0)diagnostic?.Invoke(tail.ToString().Trim());
            return kind;
        }
        public override async ValueTask<int> ReadAsync(Memory<byte> buffer,CancellationToken ct=default){
            while(pos==length&&!Done){
                char type=await Next(ct);
                if(type=='D')continue;
                if(type=='E')throw new IOException(Message+" "+tail);
                if(type=='F')return 0;
                if(type!='L')throw new IOException("Tipo de resposta desconhecido do N100.");
                pos=length;
            }
            int n=Math.Min(buffer.Length,length-pos);
            payload.AsMemory(pos,n).CopyTo(buffer);pos+=n;return n;
        }
        public override Task<int> ReadAsync(byte[] b,int o,int n,CancellationToken ct)=>ReadAsync(b.AsMemory(o,n),ct).AsTask();
        public override bool CanRead=>true;
        public override bool CanSeek=>false;
        public override bool CanWrite=>false;
        public override long Length=>throw new NotSupportedException();
        public override long Position{get=>throw new NotSupportedException();set=>throw new NotSupportedException();}
        public override int Read(byte[] b,int o,int n)=>throw new NotSupportedException();
        public override void Flush(){}
        public override long Seek(long offset,SeekOrigin origin)=>throw new NotSupportedException();
        public override void SetLength(long value)=>throw new NotSupportedException();
        public override void Write(byte[] b,int o,int n)=>throw new NotSupportedException();
    }
}
