using System.Buffers.Binary;
using System.Runtime.InteropServices;

internal static class M17Voice
{
    internal const int MaxBytes = 160_000;

    internal static byte[] Decode(string path,int rate,byte[] coded,CancellationToken cancellation)
    {
        if(!File.Exists(path))throw new InvalidOperationException("Motor Codec2 ausente na pasta app/tools/codec2.");
        IntPtr library;
        try
        {
            library=NativeLibrary.Load(path,typeof(M17Voice).Assembly,
                DllImportSearchPath.UseDllDirectoryForDependencies|DllImportSearchPath.System32);
        }
        catch(DllNotFoundException)
        {
            throw new InvalidOperationException("O Windows não conseguiu carregar o motor Codec2.");
        }
        try
        {
            var create=Export<Create>(library,"codec2_create");
            var destroy=Export<Destroy>(library,"codec2_destroy");
            var samples=Export<FrameSize>(library,"codec2_samples_per_frame");
            var bits=Export<FrameSize>(library,"codec2_bits_per_frame");
            var decode=Export<DecodeFrame>(library,"codec2_decode");
            var decoder=create(rate==3200?0:2);
            if(decoder==IntPtr.Zero)throw new InvalidOperationException("Modo Codec2 indisponível no motor local.");
            try
            {
                var frameSamples=samples(decoder);
                if(frameSamples!=(rate==3200?160:320)||bits(decoder)!=64)
                    throw new InvalidOperationException("O modo Codec2 informou um quadro incompatível.");
                var output=Pcm16Wave.Mono(coded.Length/8*frameSamples*2,8000);
                var payload=new byte[8];
                var speech=new short[frameSamples];
                var offset=44;
                for(var block=0;block<coded.Length;block+=8)
                {
                    cancellation.ThrowIfCancellationRequested();
                    coded.AsSpan(block,8).CopyTo(payload);
                    decode(decoder,speech,payload);
                    foreach(var sample in speech)
                    {
                        BinaryPrimitives.WriteInt16LittleEndian(output.AsSpan(offset,2),sample);
                        offset+=2;
                    }
                }
                return output;
            }
            finally{destroy(decoder);}
        }
        catch(EntryPointNotFoundException)
        {
            throw new InvalidOperationException("A biblioteca Codec2 está incompatível com a Estação.");
        }
        finally{NativeLibrary.Free(library);}
    }

    private static T Export<T>(IntPtr library,string name) where T:Delegate =>
        Marshal.GetDelegateForFunctionPointer<T>(NativeLibrary.GetExport(library,name));

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate IntPtr Create(int mode);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate void Destroy(IntPtr decoder);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate int FrameSize(IntPtr decoder);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate void DecodeFrame(IntPtr decoder,[Out] short[] speech,byte[] payload);
}
