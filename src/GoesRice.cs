using System.Runtime.InteropServices;

static class GoesRice
{
    [StructLayout(LayoutKind.Sequential)]
    struct Parameters { public int Flags,Bits,Block,Width; }
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    delegate int DecodeRow([Out] byte[] output,ref nuint size,byte[] input,nuint length,ref Parameters parameters);
    [StructLayout(LayoutKind.Sequential)]
    struct AecStream
    {
        public IntPtr Input;
        public nuint InputLength,InputRead;
        public IntPtr Output;
        public nuint OutputCapacity,OutputWritten;
        public uint Bits,Block,BlocksPerLine,Flags;
        public IntPtr State;
    }
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    delegate int DecodeAec(ref AecStream stream);

    public static byte[] Decode(byte[] data,int header,int width,int height,int flags,int block,int[] lengths)
    {
        if(lengths.Length!=height||lengths.Any(n=>n is <=0 or >65536)||lengths.Sum(n=>(long)n)!=data.Length-header||
            block is not (8 or 16 or 32)||width<block||width>32768||(flags&~(1|8|16|32|128))!=0)
            throw new InvalidDataException("Parâmetros Rice ou limites dos pacotes incompatíveis.");
        if(width>4096)return DecodeWide(data,header,width,height,flags,block,lengths);
        var file=Path.Combine(AppContext.BaseDirectory,"tools","satdump","szip.dll");
        if(!NativeLibrary.TryLoad(file,out var library))throw new InvalidDataException("Biblioteca Rice indisponível no portátil.");
        try{
            if(!NativeLibrary.TryGetExport(library,"SZ_BufftoBuffDecompress",out var function))
                throw new InvalidDataException("Decodificador Rice indisponível.");
            var decode=Marshal.GetDelegateForFunctionPointer<DecodeRow>(function);
            var parameters=new Parameters {Flags=flags|128,Bits=8,Block=block,Width=width};
            var pixels=new byte[checked(width*height)];
            var row=new byte[width];int offset=header;
            for(int y=0;y<height;y++){
                int count=lengths[y];var input=data.AsSpan(offset,count).ToArray();nuint size=(nuint)width;
                if(decode(row,ref size,input,(nuint)count,ref parameters)!=0||size!=(nuint)width)
                    throw new InvalidDataException($"Linha Rice {y+1} incompleta.");
                row.CopyTo(pixels,y*width);offset+=count;
            }
            return pixels;
        }finally{NativeLibrary.Free(library);}
    }

    static byte[] DecodeWide(byte[] data,int offset,int width,int height,int flags,int block,int[] lengths)
    {
        // The separately shipped SZIP compatibility library limits scanlines to 4096 pixels.
        // SatDump exports the underlying libaec decoder without that SZIP limit.
        var file=Path.Combine(AppContext.BaseDirectory,"tools","satdump","satdump_core.dll");
        if(!NativeLibrary.TryLoad(file,typeof(GoesRice).Assembly,
            DllImportSearchPath.UseDllDirectoryForDependencies|DllImportSearchPath.SafeDirectories,out var library))
            throw new InvalidDataException("Decodificador Rice para linhas largas indisponível.");
        try
        {
            if(!NativeLibrary.TryGetExport(library,"aec_buffer_decode",out var function))
                throw new InvalidDataException("Decodificador Rice para linhas largas indisponível.");
            var decode=Marshal.GetDelegateForFunctionPointer<DecodeAec>(function);
            int blocks=(width+block-1)/block;
            var row=new byte[blocks*block];
            var pixels=new byte[checked(width*height)];
            var inputPin=GCHandle.Alloc(data,GCHandleType.Pinned);
            var rowPin=default(GCHandle);
            try
            {
                rowPin=GCHandle.Alloc(row,GCHandleType.Pinned);
                for(int y=0;y<height;y++)
                {
                    var stream=new AecStream {
                        Input=inputPin.AddrOfPinnedObject()+offset, InputLength=(nuint)lengths[y],
                        Output=rowPin.AddrOfPinnedObject(), OutputCapacity=(nuint)row.Length,
                        Bits=8, Block=(uint)block, BlocksPerLine=(uint)blocks,
                        Flags=((flags&16)!=0?4u:0u)|((flags&32)!=0?8u:0u)
                    };
                    if(decode(ref stream)!=0||stream.OutputWritten!=(nuint)row.Length)
                        throw new InvalidDataException($"Linha Rice {y+1} incompleta.");
                    row.AsSpan(0,width).CopyTo(pixels.AsSpan(y*width));
                    offset+=lengths[y];
                }
                return pixels;
            }
            finally
            {
                if(rowPin.IsAllocated)rowPin.Free();
                inputPin.Free();
            }
        }
        finally{NativeLibrary.Free(library);}
    }
}
