using System.Buffers.Binary;
using System.Runtime.InteropServices;

static class FreeDvReceiver
{
    public const int Rate=8000;
    public const int MaximumBytes=180*Rate*2;
    const int Sync=0x2,Payload=0x4,BitErrors=0x8;
    public static bool Accepts(string mode,long? bytes) =>
        (mode is "1600" or "700D" or "700E")&&(bytes is >= Rate*2 and <= MaximumBytes)&&bytes%2==0;

    public static object Decode(string path,string mode,byte[] pcm,CancellationToken cancellation)
    {
        IntPtr library;
        try
        {
            library=NativeLibrary.Load(path,typeof(FreeDvReceiver).Assembly,
                DllImportSearchPath.UseDllDirectoryForDependencies|DllImportSearchPath.System32);
        }
        catch(DllNotFoundException)
        {
            throw new InvalidOperationException("O motor Codec2 não está disponível para receber FreeDV.");
        }
        try
        {
            var open=Export<Open>(library,"freedv_open");
            var close=Export<Close>(library,"freedv_close");
            var decoder=open(mode switch {"1600"=>0,"700D"=>7,"700E"=>13,_=>throw new InvalidOperationException("Modo FreeDV não disponível.")});
            if(decoder==IntPtr.Zero)throw new InvalidOperationException("O motor Codec2 não oferece este modo FreeDV.");
            try{return Receive(library,decoder,mode,pcm,cancellation);}
            finally{close(decoder);}
        }
        catch(EntryPointNotFoundException)
        {
            throw new InvalidOperationException("O motor Codec2 não oferece as funções FreeDV desta versão.");
        }
        finally{NativeLibrary.Free(library);}
    }

    static object Receive(IntPtr library,IntPtr decoder,string mode,byte[] pcm,CancellationToken cancellation)
    {
        var next=Export<ReadInt>(library,"freedv_nin");
        var rx=Export<ReceiveAudio>(library,"freedv_rx");
        var status=Export<ReadInt>(library,"freedv_get_rx_status");
        var stats=Export<ReadStats>(library,"freedv_get_modem_stats");
        var maxInput=Export<ReadInt>(library,"freedv_get_n_max_modem_samples")(decoder);
        var maxOutput=Export<ReadInt>(library,"freedv_get_n_max_speech_samples")(decoder);
        var outputRate=Export<ReadInt>(library,"freedv_get_speech_sample_rate")(decoder);
        var inputRate=Export<ReadInt>(library,"freedv_get_modem_sample_rate")(decoder);
        if(maxInput is <1 or >8192||maxOutput is <1 or >8192||inputRate!=Rate||outputRate!=Rate)
            throw new InvalidOperationException("O motor FreeDV informou parâmetros de áudio incompatíveis.");
        Export<SetSquelch>(library,"freedv_set_squelch_en")(decoder,true);
        Export<SetThreshold>(library,"freedv_set_snr_squelch_thresh")(decoder,-99);
        var input=new short[maxInput];
        var speech=new short[maxOutput];
        using var output=new MemoryStream(pcm.Length);
        var trace=new List<object>();
        var first=0;
        var syncedBlocks=0;
        var speechBlocks=0;
        var errorBlocks=0;
        var nextTrace=0;
        var previous=-1;
        while(first<pcm.Length/2)
        {
            cancellation.ThrowIfCancellationRequested();
            var length=next(decoder);
            if(length<1||length>maxInput)throw new InvalidOperationException("O tamanho do quadro FreeDV mudou para um valor incompatível.");
            if(first+length>pcm.Length/2)break;
            for(var i=0;i<length;i++)input[i]=BinaryPrimitives.ReadInt16LittleEndian(pcm.AsSpan((first+i)*2,2));
            var samples=rx(decoder,speech,input);
            if(samples<0||samples>speech.Length)throw new InvalidOperationException("O motor FreeDV retornou um quadro incompleto.");
            var flags=status(decoder);
            var locked=(flags&Sync)!=0;
            var errors=(flags&BitErrors)!=0;
            if(locked)syncedBlocks++;
            if(locked&&errors)errorBlocks++;
            if(locked&&(flags&Payload)!=0&&samples>0)
            {
                speechBlocks++;
                output.Write(MemoryMarshal.AsBytes(speech.AsSpan(0,samples)));
                if(output.Length>MaximumBytes+32768)
                    throw new InvalidOperationException("O áudio FreeDV passou do limite desta sessão.");
            }
            if(first>=nextTrace||flags!=previous)
            {
                stats(decoder,out _,out var estimate);
                trace.Add(new {seconds=(double)first/Rate,snrDb=locked&&float.IsFinite(estimate)?(float?)estimate:null,
                    sync=locked,errors});
                nextTrace=first+Rate/4;
                previous=flags;
            }
            first+=length;
        }
        var wave=Pcm16Wave.Mono((int)output.Length,outputRate);
        output.GetBuffer().AsSpan(0,(int)output.Length).CopyTo(wave.AsSpan(44));
        return new {mode,sampleRate=outputRate,sourceSeconds=(double)(pcm.Length/2)/Rate,
            decodedSeconds=output.Length/(2d*outputRate),syncedBlocks,speechBlocks,errorBlocks,
            trace,wave=speechBlocks>0?wave:null};
    }

    static T Export<T>(IntPtr library,string name) where T:Delegate =>
        Marshal.GetDelegateForFunctionPointer<T>(NativeLibrary.GetExport(library,name));
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate IntPtr Open(int mode);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate void Close(IntPtr decoder);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate int ReadInt(IntPtr decoder);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate int ReceiveAudio(IntPtr decoder,[Out] short[] speech,short[] input);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate void ReadStats(IntPtr decoder,out int sync,out float snr);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate void SetSquelch(IntPtr decoder,[MarshalAs(UnmanagedType.I1)] bool enabled);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate void SetThreshold(IntPtr decoder,float threshold);
}
