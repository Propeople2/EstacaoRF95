using System.Buffers.Binary;
using System.Globalization;

sealed record WeakSignalMessage(int Score,double Seconds,double AudioHz,string Text);
sealed record WsprMessage(int SnrDb,double Seconds,double AudioHz,int DriftHz,string Text);
sealed record JtMessage(int SnrDb,double Seconds,int AudioHz,string Text);

static class WeakSignalAudio
{
    public static bool Accepts(string mode,long? length)=>mode switch
    {
        "WSPR" or "FST4W"=>length is >=44 and <=3_000_000,
        "FST4" or "Q65" or "JT4" or "JT9" or "JT65"=>length is >=44 and <=1_500_000,
        "FT8" or "FT4" or "MSK144"=>length is >=44 and <=400_000,
        _=>false
    };

    public static async Task<object> Decode(RadioTools tools,string mode,Stream input,int length,CancellationToken cancellation)
    {
        var wav=new byte[length];
        await input.ReadExactlyAsync(wav,cancellation);
        bool legacy=mode is "JT4" or "JT9" or "JT65";
        bool jtMode=legacy || mode is "Q65" or "FST4" or "FST4W" or "MSK144";
        var limit=mode switch {"WSPR" or "FST4W"=>1_440_000,"FST4" or "Q65" or "JT4" or "JT9" or "JT65"=>720_000,"FT8" or "MSK144"=>180_000,_=>90_000};
        var canonical=Canonical(wav,limit,legacy?648_000:jtMode?limit:mode=="WSPR"?1_368_000:limit*4/5,mode);
        if(jtMode)return await DecodeJt(tools,mode,canonical,limit/12000,cancellation);
        if(mode=="WSPR")return await DecodeWspr(tools,canonical,cancellation);
        var path=Path.Combine(Path.GetTempPath(),$"rf95-weak-{Guid.NewGuid():N}.wav");
        try
        {
            await File.WriteAllBytesAsync(path,canonical,cancellation);
            var result=await tools.Run("ft8-receive",[mode,path],TimeSpan.FromSeconds(20),cancellation);
            var messages=new List<WeakSignalMessage>();
            foreach(var line in result.Output.Split('\n'))
            {
                var parts=line.TrimEnd('\r').Split('\t',4);
                if(parts.Length!=4||parts[3].Length is <1 or >160||
                    !int.TryParse(parts[0],CultureInfo.InvariantCulture,out var score)||
                    !double.TryParse(parts[1],CultureInfo.InvariantCulture,out var seconds)||!double.IsFinite(seconds)||
                    !double.TryParse(parts[2],CultureInfo.InvariantCulture,out var hz)||!double.IsFinite(hz))continue;
                messages.Add(new WeakSignalMessage(score,seconds,hz,parts[3]));
            }
            return messages.ToArray();
        }
        finally{File.Delete(path);}
    }

    static async Task<JtMessage[]> DecodeJt(RadioTools tools,string mode,byte[] wav,int period,CancellationToken cancellation)
    {
        var folder=Directory.CreateTempSubdirectory("rf95-wsjt-");
        try
        {
            string file=mode=="MSK144"?"000000_000000.wav":"000000_0000.wav";
            await File.WriteAllBytesAsync(Path.Combine(folder.FullName,file),wav,cancellation);
            var result=await tools.Run("jt9",["--"+mode.ToLowerInvariant(),"-p",period.ToString(CultureInfo.InvariantCulture),
                "-w","0","-m","1",file],TimeSpan.FromSeconds(60),cancellation,workingDirectory:folder.FullName);
            var messages=new List<JtMessage>();
            bool finished=false;
            var marker=mode switch {"JT4"=>'$',"JT9"=>'@',"JT65"=>'#',"Q65"=>':',"MSK144"=>'&',_=>'`'};
            int markerColumn=mode=="MSK144"?21:19;
            int textColumn=markerColumn+3;
            int messageLength=mode is "JT4" or "JT9" or "JT65"?22:37;
            foreach(var line in result.Output.Split('\n'))
            {
                if(line.StartsWith("<DecodeFinished>",StringComparison.Ordinal)){finished=true;continue;}
                if(line.Length<=textColumn || line[markerColumn]!=marker)continue;
                var fields=line[..markerColumn].Split(' ',StringSplitOptions.RemoveEmptyEntries);
                if(fields.Length!=4 || !int.TryParse(fields[1],CultureInfo.InvariantCulture,out var snr) ||
                    !double.TryParse(fields[2],CultureInfo.InvariantCulture,out var delta) || !double.IsFinite(delta) ||
                    !int.TryParse(fields[3],CultureInfo.InvariantCulture,out var hz))
                    throw new InvalidOperationException("Saída de mensagem incompatível com o leitor WSJT-X.");
                var text=line.Substring(textColumn,Math.Min(messageLength,line.Length-textColumn)).Trim();
                if(text.Length>0)messages.Add(new(snr,delta,hz,text));
            }
            if(!finished)throw new InvalidOperationException("O jt9 do WSJT-X não confirmou o fim da decodificação.");
            return messages.ToArray();
        }
        finally{folder.Delete(recursive:true);}
    }

    static async Task<WsprMessage[]> DecodeWspr(RadioTools tools,byte[] wave,CancellationToken cancellation)
    {
        // wsprd writes its log and FFTW wisdom in the selected data directory.
        var folder=Directory.CreateTempSubdirectory("rf95-wspr-");
        const string file="000000_0000.wav";
        try
        {
            await File.WriteAllBytesAsync(Path.Combine(folder.FullName,file),wave,cancellation);
            var result=await tools.Run("wsprd",["-a",".","-H","-f","0",file],TimeSpan.FromSeconds(45),cancellation,
                workingDirectory:folder.FullName);
            var lines=result.Output.Split('\n',StringSplitOptions.TrimEntries|StringSplitOptions.RemoveEmptyEntries);
            if(!lines.Contains("<DecodeFinished>",StringComparer.Ordinal))
                throw new InvalidOperationException("O wsprd encerrou sem confirmar o fim da decodificação.");
            var messages=new List<WsprMessage>();
            foreach(var line in lines)
            {
                var fields=line.Split((char[]?)null,6,StringSplitOptions.TrimEntries|StringSplitOptions.RemoveEmptyEntries);
                if(fields.Length!=6||fields[0]!="0000"||fields[5].Length is <1 or >120||
                    !int.TryParse(fields[1],CultureInfo.InvariantCulture,out var snr)||
                    !double.TryParse(fields[2],CultureInfo.InvariantCulture,out var seconds)||!double.IsFinite(seconds)||
                    !double.TryParse(fields[3],CultureInfo.InvariantCulture,out var mhz)||!double.IsFinite(mhz)||
                    mhz is <.0013 or >.0017||
                    !int.TryParse(fields[4],CultureInfo.InvariantCulture,out var drift))continue;
                messages.Add(new WsprMessage(snr,seconds,Math.Round(mhz*1e6),drift,fields[5]));
            }
            return messages.ToArray();
        }
        finally{folder.Delete(recursive:true);}
    }

    static byte[] Canonical(ReadOnlySpan<byte> wav,int limit,int minimum,string mode)
    {
        if(wav.Length<44||!wav[..4].SequenceEqual("RIFF"u8)||!wav.Slice(8,4).SequenceEqual("WAVE"u8))
            throw new InvalidOperationException("Escolha um WAV de áudio PCM mono a 12 kHz.");
        bool valid=false;
        var samples=ReadOnlySpan<byte>.Empty;
        for(var offset=12;offset+8<=wav.Length;)
        {
            var name=wav.Slice(offset,4);
            var length=BinaryPrimitives.ReadUInt32LittleEndian(wav.Slice(offset+4,4));
            var start=offset+8;
            if(length>wav.Length-start)throw new InvalidOperationException("Arquivo WAV truncado.");
            var data=wav.Slice(start,(int)length);
            if(name.SequenceEqual("fmt "u8)&&length>=16)
                valid=BinaryPrimitives.ReadUInt16LittleEndian(data)==1&&
                    BinaryPrimitives.ReadUInt16LittleEndian(data[2..])==1&&
                    BinaryPrimitives.ReadUInt32LittleEndian(data[4..])==12000&&
                    BinaryPrimitives.ReadUInt16LittleEndian(data[12..])==2&&
                    BinaryPrimitives.ReadUInt16LittleEndian(data[14..])==16;
            if(name.SequenceEqual("data"u8))samples=data;
            offset=start+(int)length+(int)(length&1);
        }
        if(!valid||samples.Length<minimum*2||samples.Length>limit*2||samples.Length%2!=0)
            throw new InvalidOperationException(mode=="WSPR"
                ?"Use WAV PCM de 16 bits, mono a 12 kHz, com 114 a 120 segundos para WSPR."
                :mode is "JT4" or "JT9" or "JT65" ? $"Use WAV PCM mono de 16 bits a 12 kHz de 54 a 60 segundos para {mode}."
                    :mode is "FST4W" or "FST4" or "Q65" or "MSK144"
                    ?$"Use WAV PCM de 16 bits, mono a 12 kHz, com {limit/12000} segundos para {mode}."
                    :"Use WAV PCM de 16 bits, mono a 12 kHz, de uma janela FT8 ou FT4.");
        var output=new byte[44+samples.Length];
        "RIFF"u8.CopyTo(output);
        "WAVEfmt "u8.CopyTo(output.AsSpan(8));
        "data"u8.CopyTo(output.AsSpan(36));
        BinaryPrimitives.WriteInt32LittleEndian(output.AsSpan(4),output.Length-8);
        BinaryPrimitives.WriteInt32LittleEndian(output.AsSpan(16),16);
        BinaryPrimitives.WriteUInt16LittleEndian(output.AsSpan(20),1);
        BinaryPrimitives.WriteUInt16LittleEndian(output.AsSpan(22),1);
        BinaryPrimitives.WriteInt32LittleEndian(output.AsSpan(24),12000);
        BinaryPrimitives.WriteInt32LittleEndian(output.AsSpan(28),24000);
        BinaryPrimitives.WriteUInt16LittleEndian(output.AsSpan(32),2);
        BinaryPrimitives.WriteUInt16LittleEndian(output.AsSpan(34),16);
        BinaryPrimitives.WriteInt32LittleEndian(output.AsSpan(40),samples.Length);
        samples.CopyTo(output.AsSpan(44));
        return output;
    }
}
