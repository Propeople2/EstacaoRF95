using System.Runtime.InteropServices;

static class DabLayerTwo
{
    const string Library="mpg123.dll";
    [DllImport(Library)] static extern int mpg123_init();
    [DllImport(Library)] static extern IntPtr mpg123_new(IntPtr decoder,out int error);
    [DllImport(Library)] static extern void mpg123_delete(IntPtr handle);
    [DllImport(Library)] static extern int mpg123_open_feed(IntPtr handle);
    [DllImport(Library)] static extern int mpg123_feed(IntPtr handle,byte[] input,nuint size);
    [DllImport(Library)] static extern int mpg123_getformat(IntPtr handle,out int rate,out int channels,out int encoding);
    [DllImport(Library)] static extern int mpg123_read(IntPtr handle,[Out] byte[] output,nuint size,out nuint used);
    static readonly Lazy<int> Init=new(mpg123_init);
    static readonly int[] Rates=[0,32,48,56,64,80,96,112,128,160,192,224,256,320,384,0];
    public static byte[] Decode(byte[] input)
    {
        int offset=0,count=0,channels=0;
        while(offset<input.Length)
        {
            // MPEG-1 Layer II at 48 kHz. Other DAB profiles require separate validation.
            if(input.Length-offset<4||input[offset]!=255||(input[offset+1]&254)!=252||(input[offset+2]&12)!=4)
                throw new InvalidDataException("O serviço não contém MPEG-1 Layer II de 48 kHz suportado.");
            int size=3*Rates[input[offset+2]>>4]+((input[offset+2]>>1)&1);
            int current=(input[offset+3]>>6)==3?1:2;
            if(size<5||size>input.Length-offset||(channels!=0&&current!=channels))
                throw new InvalidDataException("Quadro MPEG truncado ou formato variável.");
            channels=current;offset+=size;count++;
        }
        if(count<2||count>6000)throw new InvalidDataException("Escolha entre 2 e 6000 quadros MPEG.");
        if(Init.Value!=0)throw new IOException("Motor MPEG indisponível.");
        var handle=mpg123_new(IntPtr.Zero,out _);
        if(handle==IntPtr.Zero)throw new IOException("Falha ao abrir o motor MPEG.");
        try
        {
            if(mpg123_open_feed(handle)!=0||mpg123_feed(handle,input,(nuint)input.Length)!=0)
                throw new InvalidDataException("Fluxo MPEG recusado.");
            int total=count*1152*channels*2;
            var wave=Pcm16Wave.Create(total,48000,channels);
            var block=new byte[16384];int written=0;
            while(true)
            {
                int status=mpg123_read(handle,block,(nuint)block.Length,out var used);
                if(status==-11 && (mpg123_getformat(handle,out var rate,out var ch,out var encoding)!=0||
                    rate!=48000||ch!=channels||encoding!=208))throw new InvalidDataException("Formato PCM inesperado.");
                if(used>(nuint)(total-written))throw new InvalidDataException("Duração MPEG incompatível.");
                block.AsSpan(0,(int)used).CopyTo(wave.AsSpan(44+written));written+=(int)used;
                if(status is -10 or -12)break;
                if(status!=0 && status!=-11 || status==0 && used==0)throw new InvalidDataException("Falha de decodificação MPEG.");
            }
            if(written!=total)throw new InvalidDataException("Áudio MPEG incompleto.");
            return wave;
        }
        finally{mpg123_delete(handle);}
    }
}
