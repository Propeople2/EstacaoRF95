using System.Security.Cryptography;
using System.Text.Json;

sealed class ScheduledArchiveRecovery(string directory)
{
    const int BlockBytes=65536;
    sealed record Journal(ArchiveEntry Entry,string[] Hashes);

    string PathFor(Guid id,string suffix)=>Path.Combine(directory,id.ToString("N")+suffix);

    public bool Pending(Guid id)=>File.Exists(PathFor(id,".recovery"));
    public bool Published(Guid id)=>File.Exists(PathFor(id,".json"));

    public async Task<ArchiveEntry> Store(Guid id,ArchiveEntry entry,byte[] data,CancellationToken cancellation)
    {
        if(data.Length==0||data.Length%2!=0||data.Length!=entry.Bytes)
            throw new IOException("I/Q agendado sem pares completos para arquivar.");
        Directory.CreateDirectory(directory);
        var raw=PathFor(id,".recovery-iq");
        var destination=PathFor(id,".iq");
        var metadata=PathFor(id,".json");
        var journalPath=PathFor(id,".recovery");
        if(File.Exists(raw)||File.Exists(destination)||File.Exists(metadata)||File.Exists(journalPath))
            throw new IOException("Já existem dados ou um pedido de recuperação para esta captura.");
        var hashes=new string[(data.Length+BlockBytes-1)/BlockBytes];
        for(var block=0;block<hashes.Length;block++)
        {
            var start=block*BlockBytes;
            hashes[block]=Convert.ToHexString(SHA256.HashData(data.AsSpan(start,Math.Min(BlockBytes,data.Length-start))));
        }
        entry=entry with {Sha256=Convert.ToHexString(SHA256.HashData(data))};
        await WriteMetadata(journalPath,new Journal(entry,hashes),cancellation);
        try
        {
            await WriteData(raw,data,cancellation);
            File.Move(raw,destination);
            await WriteMetadata(metadata,entry,cancellation);
        }
        catch(Exception error) when(error is IOException or UnauthorizedAccessException)
        {
            throw new IOException("Recuperação pendente: a gravação não pôde concluir a escrita ou os metadados. "+error.Message,error);
        }
        TryDelete(journalPath);
        return entry;
    }

    public async Task<ArchiveEntry> Recover(Guid id,Action<long> ensureRoom,CancellationToken cancellation)
    {
        var metadata=PathFor(id,".json");
        if(Published(id))
        {
            var existing=await ReadJson<ArchiveEntry>(metadata,cancellation);
            if(existing.Id!=id.ToString("N")||existing.Bytes<=0||existing.Bytes>72_000_000||existing.Bytes%2!=0)
                throw new IOException("Identificador ou tamanho incompatível com a captura agendada.");
            await VerifyDestination(PathFor(id,".iq"),existing.Bytes,existing.Sha256??"",cancellation);
            return existing;
        }
        var journal=await ReadJson<Journal>(PathFor(id,".recovery"),cancellation);
        var entry=journal.Entry;
        if(entry is null||journal.Hashes is null||entry.Id!=id.ToString("N")||entry.Bytes<=0||entry.Bytes>72_000_000||entry.Bytes%2!=0||
           journal.Hashes.Length!=(entry.Bytes+BlockBytes-1)/BlockBytes)
            throw new IOException("Registro de recuperação incompatível com esta captura.");
        var destination=PathFor(id,".iq");
        var raw=PathFor(id,".recovery-iq");
        var fromRaw=File.Exists(raw);
        var source=fromRaw?raw:destination;
        if(!File.Exists(source))
            throw new IOException("A gravação não deixou dados I/Q para recuperar. O registro da tarefa foi preservado.");
        long verified=0,length;
        string sha;
        using(var hash=IncrementalHash.CreateHash(HashAlgorithmName.SHA256))
        {
            await using var input=File.OpenRead(source);
            length=input.Length;
            var buffer=new byte[BlockBytes];
            foreach(var expected in journal.Hashes)
            {
                var count=(int)Math.Min(BlockBytes,entry.Bytes-verified);
                if(length-verified<count)break;
                await input.ReadExactlyAsync(buffer.AsMemory(0,count),cancellation);
                if(Convert.ToHexString(SHA256.HashData(buffer.AsSpan(0,count)))!=expected)break;
                hash.AppendData(buffer,0,count);
                verified+=count;
            }
            sha=Convert.ToHexString(hash.GetHashAndReset());
        }
        if(verified==0)throw new IOException("Nenhum bloco I/Q íntegro pôde ser confirmado. Os dados ficaram em recuperação.");
        if(verified==entry.Bytes&&sha!=entry.Sha256)
            throw new IOException("A soma de verificação da captura não corresponde ao registro da gravação.");
        if(fromRaw)
        {
            var hasDestination=File.Exists(destination);
            // Older versions copied directly to the final name and could leave a short copy there.
            var interruptedCopy=hasDestination&&await IsShortPrefix(raw,destination,verified,cancellation);
            if(hasDestination&&!interruptedCopy)
                await VerifyDestination(destination,verified,sha,cancellation);
            else
            {
                if(verified!=length)ensureRoom(verified);
                if(interruptedCopy)File.Move(destination,RecoveryScratchFor(id,"interrompido"));
                if(verified==length)File.Move(raw,destination);
                else await CopyVerifiedPrefix(raw,destination,RecoveryScratchFor(id,"copia"),verified,cancellation);
            }
        }
        else if(verified!=length)
        {
            // The finalized name only exists after moving a fully written file.
            // Keep damaged data separate and let a retry validate the saved prefix.
            ensureRoom(verified);
            File.Move(destination,raw);
            await CopyVerifiedPrefix(raw,destination,RecoveryScratchFor(id,"copia"),verified,cancellation);
        }
        await VerifyDestination(destination,verified,sha,cancellation);
        var recovered=entry with {Bytes=verified,Sha256=sha,
            Note=entry.Note+$" · Recuperação: {verified/2} de {entry.Bytes/2} pares I/Q verificados"};
        await WriteMetadata(metadata,recovered,cancellation);
        return recovered;
    }

    static async Task VerifyDestination(string path,long bytes,string sha,CancellationToken cancellation)
    {
        await using var file=File.OpenRead(path);
        if(file.Length!=bytes||Convert.ToHexString(await SHA256.HashDataAsync(file,cancellation))!=sha)
            throw new IOException("Já existe I/Q diferente no destino. Os dados em recuperação foram preservados.");
    }

    string RecoveryScratchFor(Guid id,string purpose)=>PathFor(id,$".{purpose}-{Guid.NewGuid():N}.recovery-iq");

    static async Task<bool> IsShortPrefix(string raw,string target,long verified,CancellationToken cancellation)
    {
        await using var existing=File.OpenRead(target);
        var remaining=existing.Length;
        if(remaining<=0||remaining>=verified)return false;
        await using var source=File.OpenRead(raw);
        var left=new byte[BlockBytes];
        var right=new byte[BlockBytes];
        while(remaining>0)
        {
            var count=(int)Math.Min(BlockBytes,remaining);
            await existing.ReadExactlyAsync(left.AsMemory(0,count),cancellation);
            await source.ReadExactlyAsync(right.AsMemory(0,count),cancellation);
            if(!left.AsSpan(0,count).SequenceEqual(right.AsSpan(0,count)))return false;
            remaining-=count;
        }
        return true;
    }

    static async Task CopyVerifiedPrefix(string source,string target,string staging,long bytes,CancellationToken cancellation)
    {
        var owned=false;
        try
        {
            await using(var input=File.OpenRead(source))
            await using(var output=File.Open(staging,FileMode.CreateNew,FileAccess.Write,FileShare.None))
            {
                owned=true;
                var buffer=new byte[BlockBytes];
                while(bytes>0)
                {
                    var count=(int)Math.Min(buffer.Length,bytes);
                    await input.ReadExactlyAsync(buffer.AsMemory(0,count),cancellation);
                    await output.WriteAsync(buffer.AsMemory(0,count),cancellation);
                    bytes-=count;
                }
                output.Flush(flushToDisk:true);
            }
            cancellation.ThrowIfCancellationRequested();
            File.Move(staging,target);
        }
        finally
        {
            if(owned)TryDelete(staging);
        }
    }

    static async Task<T> ReadJson<T>(string path,CancellationToken cancellation)
    {
        try
        {
            await using var file=File.OpenRead(path);
            return await JsonSerializer.DeserializeAsync<T>(file,cancellationToken:cancellation)??
                throw new IOException("Registro de recuperação vazio.");
        }
        catch(JsonException error){throw new IOException("Registro de recuperação ilegível.",error);}
    }

    static async Task WriteData(string path,ReadOnlyMemory<byte> bytes,CancellationToken cancellation)
    {
        await using var file=File.Open(path,FileMode.CreateNew,FileAccess.Write,FileShare.None);
        await file.WriteAsync(bytes,cancellation);
        file.Flush(flushToDisk:true);
    }

    static async Task WriteMetadata<T>(string path,T data,CancellationToken cancellation)
    {
        var pending=path+".new";
        var owned=false;
        try
        {
            await using(var file=File.Open(pending,FileMode.CreateNew,FileAccess.Write,FileShare.None))
            {
                owned=true;
                await JsonSerializer.SerializeAsync(file,data,cancellationToken:cancellation);
                file.Flush(flushToDisk:true);
            }
            File.Move(pending,path);
        }
        finally {if(owned)TryDelete(pending);}
    }

    static void TryDelete(string path)
    {
        try{File.Delete(path);}
        catch(Exception error) when(error is IOException or UnauthorizedAccessException){}
    }
}
