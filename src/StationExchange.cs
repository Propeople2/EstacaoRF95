using System.Text;

sealed class StationExchange
{
    // Shared by all readers and writers in this service. Count envelope bytes
    // crossing the directory boundary, never the loopback HTTP copy.
    readonly SemaphoreSlim pacing=new(1,1);
    const int Chunk=65536;
    async Task Pace(int bytes,CancellationToken token){
        await pacing.WaitAsync(token);
        try{
            var started=System.Diagnostics.Stopwatch.GetTimestamp();
            var duration=TimeSpan.FromSeconds(bytes/(2d*1024*1024));
            while(duration-System.Diagnostics.Stopwatch.GetElapsedTime(started) is var left && left>TimeSpan.Zero)
                await Task.Delay(Math.Max(1,(int)Math.Ceiling(left.TotalMilliseconds)),token);
        }finally{pacing.Release();}
    }
    const int MaxPacket=4*1024*1024+4096+12+64+36;
    const long MaxTotal=32*1024*1024+64*36;
    static readonly byte[] Magic=Encoding.ASCII.GetBytes("RF95ENC1");
    readonly string? directory=Environment.GetEnvironmentVariable("RF95_INTERCAMBIO");
    public bool Enabled=>!string.IsNullOrWhiteSpace(directory);
    string Root(){
        if(!Enabled||!Path.IsPathFullyQualified(directory!))
            throw new InvalidOperationException("Configure uma pasta absoluta ao iniciar a Estação.");
        var path=Path.GetFullPath(directory!);
        var dir=new DirectoryInfo(path);
        if(!dir.Exists||dir.Parent is null||(dir.Attributes&FileAttributes.ReparsePoint)!=0)
            throw new IOException("Pasta de intercâmbio indisponível ou incompatível.");
        return path;
    }
    static bool Valid(string name)=>name.Length==42&&name.EndsWith(".rfiqx",StringComparison.OrdinalIgnoreCase)
        &&Guid.TryParseExact(name[..36],"D",out _);
    public List<string> List(int incoming=0){
        var result=new List<string>();
        long bytes=incoming;
        foreach(var file in new DirectoryInfo(Root()).EnumerateFiles()){
            if(file.Extension.Equals(".rfiq",StringComparison.OrdinalIgnoreCase))
                throw new IOException("Pacote aberto em pasta protegida. Use uma pasta exclusiva.");
            if(!file.Extension.Equals(".rfiqx",StringComparison.OrdinalIgnoreCase))continue;
            if(!Valid(file.Name)||(file.Attributes&FileAttributes.ReparsePoint)!=0||file.Length is <=36 or >MaxPacket)
                throw new IOException("Entrada de intercâmbio inválida.");
            bytes+=file.Length;
            if(bytes>MaxTotal||result.Count>=(incoming==0?64:63))throw new IOException("Limite da pasta excedido. Arquive entregas anteriores antes de continuar.");
            result.Add(file.Name);
        }
        result.Sort(StringComparer.Ordinal);
        return result;
    }
    async Task<byte[]> Packet(Stream source,long? length,CancellationToken token,bool fromFolder=false){
        if(length is null or <=36 or >MaxPacket)throw new IOException("Tamanho inválido do envelope.");
        var bytes=new byte[(int)length.Value];
        for(int offset=0;offset<bytes.Length;offset+=Chunk){
            var size=Math.Min(Chunk,bytes.Length-offset);
            if(fromFolder)await Pace(size,token);
            await source.ReadExactlyAsync(bytes.AsMemory(offset,size),token);
        }
        if(!bytes.AsSpan().StartsWith(Magic)||await source.ReadAsync(new byte[1],token)!=0)
            throw new IOException("O intercâmbio aceita somente envelopes RF95ENC1.");
        return bytes;
    }
    public async Task<byte[]> Read(string name,CancellationToken token){
        if(!Valid(name))throw new IOException("Nome de entrega inválido.");
        var path=Path.Combine(Root(),name);
        if((File.GetAttributes(path)&FileAttributes.ReparsePoint)!=0)throw new IOException("Atalho recusado.");
        await using var file=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read,65536,true);
        return await Packet(file,file.Length,token,true);
    }
    public async Task<string> Deliver(HttpRequest request,CancellationToken token){
        var bytes=await Packet(request.Body,request.ContentLength,token);
        var dir=Root();
        await using var lease=new FileStream(Path.Combine(dir,".rf95-writer"),FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None);
        List(bytes.Length);
        var name=Guid.NewGuid().ToString("D")+".rfiqx";
        var path=Path.Combine(dir,name);
        var tmp=path+".partial";
        var created=false;
        try{
            await using(var file=new FileStream(tmp,FileMode.CreateNew,FileAccess.Write,FileShare.None,65536,true)){
                created=true;
                for(int offset=0;offset<bytes.Length;offset+=Chunk){
                    var size=Math.Min(Chunk,bytes.Length-offset);
                    await Pace(size,token);
                    await file.WriteAsync(bytes.AsMemory(offset,size),token);
                }
                file.Flush(true);
            }
            token.ThrowIfCancellationRequested();
            File.Move(tmp,path,false);
            created=false;
            return name;
        }finally{if(created)File.Delete(tmp);}
    }
}
