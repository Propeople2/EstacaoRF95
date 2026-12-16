using System.Globalization;
using System.IO.Compression;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;

sealed record FciProjection(double LongitudeOrigin,double HeightM,double SemiMajorM,double InverseFlattening,string Sweep,
    double[] XWestRadians,double[] YNorthRadians);
sealed record FciMetadata(string Channel,string Platform,DateTimeOffset StartUtc,DateTimeOffset EndUtc,int StartRow,int EndRow,
    int Width,int Height,double Scale,double Offset,string Units,ushort Fill,ushort ValidMin,ushort ValidMax,
    int ValidPixels,ushort? CountMin,ushort? CountMax,FciProjection Projection,string Source,string SourceSha256,string CountsSha256,
    string? Compression=null);

static class FciNetcdf
{
    public const long MaximumBytes = 96 * 1024 * 1024;
    const int MaximumPixels = 16_000_000;
    const int JpegLsFilter=32018;
    static readonly string[] bands=["vis_04","vis_05","vis_06","vis_08","vis_09","nir_13","nir_16","nir_22",
        "ir_38","wv_63","wv_73","ir_87","ir_97","ir_105","ir_123","ir_133","vis_06_hr","nir_22_hr","ir_38_hr","ir_105_hr"];
    public static bool Supports(string channel)=>bands.Contains(channel,StringComparer.Ordinal);

    static readonly Lazy<IntPtr> hdf=new(LoadLibrary);
    static readonly Lazy<bool> jls=new(RegisterJpegLs);
    const string HdfName="rf95-fci-hdf5";

    static FciNetcdf() => NativeLibrary.SetDllImportResolver(typeof(FciNetcdf).Assembly,(name,_,_) =>
        name==HdfName?hdf.Value:IntPtr.Zero);

    static IntPtr LoadLibrary()
    {
        var path=Path.Combine(AppContext.BaseDirectory,"tools","satdump","hdf5.dll");
        if(!NativeLibrary.TryLoad(path,typeof(FciNetcdf).Assembly,
            DllImportSearchPath.UseDllDirectoryForDependencies|DllImportSearchPath.SafeDirectories,out var handle))
            throw new InvalidDataException("Biblioteca HDF5 do SatDump indisponível.");
        return handle;
    }

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    delegate void RegisterFilter();

    static bool RegisterJpegLs()
    {
        var folder=Path.Combine(AppContext.BaseDirectory,"tools","satdump");
        var search=DllImportSearchPath.UseDllDirectoryForDependencies|DllImportSearchPath.SafeDirectories;
        var cookie=AddDllDirectory(folder);
        if(cookie==IntPtr.Zero)return false;
        try
        {
            // The plugin resides below the directory containing its native dependencies.
            if(!NativeLibrary.TryLoad(Path.Combine(folder,"plugins","official_products_support.dll"),typeof(FciNetcdf).Assembly,search,out var plugin)
                ||!NativeLibrary.TryGetExport(plugin,"register_MTG_FILTER",out var function))return false;
            Marshal.GetDelegateForFunctionPointer<RegisterFilter>(function)();
            return H5Zfilter_avail(JpegLsFilter)>0;
        }
        finally{RemoveDllDirectory(cookie);}
    }

    static long Type(string name)=>Marshal.ReadInt64(NativeLibrary.GetExport(hdf.Value,name));
    static long Valid(long value,string error)=>value<0?throw new InvalidDataException(error):value;
    static double Required(double? value,string field)=>value is double number&&double.IsFinite(number)
        ?number:throw new InvalidDataException($"Atributo FCI {field} ausente ou inválido.");

    sealed class Handle(long id,Func<long,int> close):IDisposable
    {
        public long Id {get;}=id;
        public string? Compression {get;set;}
        public void Dispose()=>close(Id);
    }

    public static (FciMetadata Metadata,string Preview) ConvertChunk(string input,string folder,string source,string channel,CancellationToken cancel)
    {
        if(!Supports(channel))throw new InvalidDataException("Selecione um canal FCI conhecido.");
        Valid(H5open(),"Inicialização HDF5 indisponível.");
        H5Eset_auto2(0,IntPtr.Zero,IntPtr.Zero);
        Valid(H5PLset_loading_state(0),"Não foi possível limitar a carga de filtros HDF5.");
        using var file=new Handle(Valid(H5Fopen(input,0,0),"O arquivo não é um NetCDF-4 HDF5 legível."),H5Fclose);
        var platform=Text(file.Id,"platform");
        if(platform is null || !(platform is "MTI1" or "MTI2" or "MTI3"||platform.StartsWith("MTG",StringComparison.OrdinalIgnoreCase)||
            platform.StartsWith("Meteosat",StringComparison.OrdinalIgnoreCase)))
            throw new InvalidDataException("Identificação do satélite MTG ausente.");
        var start=Timestamp(Text(file.Id,"time_coverage_start"));
        var end=Timestamp(Text(file.Id,"time_coverage_end"));
        if(end<start||end-start>TimeSpan.FromMinutes(20))throw new InvalidDataException("Intervalo FCI incompatível.");

        var path="/data/"+channel+"/measured";
        using var radiance=Dataset(file.Id,path+"/effective_radiance",allowJpegLs:true);
        using var storageType=new Handle(Valid(H5Dget_type(radiance.Id),"Tipo de radiação FCI ilegível."),H5Tclose);
        if(H5Tget_class(storageType.Id)!=0||H5Tget_size(storageType.Id)!=2||H5Tget_sign(storageType.Id)!=0)
            throw new InvalidDataException("Radiação FCI deve conter contagens inteiras de 16 bits sem sinal.");
        var shape=Shape(radiance.Id);
        if(shape.Length!=2||shape[0]==0||shape[1]==0||shape[0]>22272||shape[1]>22272||shape[0]*shape[1]>MaximumPixels)
            throw new InvalidDataException("Dimensões do segmento FCI incompatíveis ou acima de 16 milhões de pixels.");
        int height=(int)shape[0],width=(int)shape[1];
        var startRow=Row(file.Id,path+"/start_position_row");
        var endRow=Row(file.Id,path+"/end_position_row");
        if(endRow-startRow+1!=height)throw new InvalidDataException("Linhas FCI não correspondem à altura da imagem.");
        var scale=Required(Attribute(radiance.Id,"scale_factor"),"scale_factor");
        var offset=Required(Attribute(radiance.Id,"add_offset"),"add_offset");
        if(scale<=0||!double.IsFinite(offset+scale*ushort.MaxValue))throw new InvalidDataException("Escala de radiância FCI inválida.");
        var units=Text(radiance.Id,"units")??throw new InvalidDataException("Unidade de radiância FCI ausente.");
        var fill=Count(Attribute(radiance.Id,"_FillValue")??ushort.MaxValue,"_FillValue");
        var limits=Numbers(radiance.Id,"valid_range",2);
        var lower=limits is null?(ushort)0:Count(limits[0],"valid_range");
        var upper=limits is null?ushort.MaxValue:Count(limits[1],"valid_range");
        if(lower>upper)throw new InvalidDataException("Intervalo válido de contagens FCI invertido.");

        using var projection=Dataset(file.Id,"/data/mtg_geos_projection");
        var longitude=Required(Attribute(projection.Id,"longitude_of_projection_origin"),"longitude_of_projection_origin");
        var altitude=Required(Attribute(projection.Id,"perspective_point_height"),"perspective_point_height");
        var major=Required(Attribute(projection.Id,"semi_major_axis"),"semi_major_axis");
        var inverse=Required(Attribute(projection.Id,"inverse_flattening"),"inverse_flattening");
        var sweep=Text(projection.Id,"sweep_angle_axis");
        if(Math.Abs(longitude)>180||altitude is <30_000_000 or >45_000_000||major is <6_000_000 or >7_000_000||
            inverse is <200 or >400||sweep is not ("x" or "y"))
            throw new InvalidDataException("Projeção geoestacionária inválida.");
        var geo=new FciProjection(longitude,altitude,major,inverse,sweep,Axis(file.Id,path+"/x",width),Axis(file.Id,path+"/y",height));

        cancel.ThrowIfCancellationRequested();
        var counts=new byte[checked(width*height*2)];
        Valid(H5Dread(radiance.Id,Type("H5T_NATIVE_UINT16_g"),0,0,0,counts),
            "Não foi possível ler os pixels FCI. Verifique a integridade do segmento.");
        var raster=MemoryMarshal.Cast<byte,ushort>(counts);
        ushort min=ushort.MaxValue,max=0;
        int valid=0;
        foreach(var count in raster)
        {
            if(count==fill||count<lower||count>upper)continue;
            min=Math.Min(min,count);max=Math.Max(max,count);valid++;
        }
        cancel.ThrowIfCancellationRequested();
        var image=channel+"-prévia.png";
        WritePreview(Path.Combine(folder,image),raster,width,height,fill,lower,upper,min,max,cancel);
        File.WriteAllBytes(Path.Combine(folder,"contagens.u16le"),counts);
        using var original=File.OpenRead(input);
        return (new(channel,platform,start,end,startRow,endRow,width,height,scale,offset,units,fill,lower,upper,valid,
            valid>0?min:null,valid>0?max:null,geo,source,System.Convert.ToHexString(SHA256.HashData(original)),
            System.Convert.ToHexString(SHA256.HashData(counts)),radiance.Compression),image);
    }

    static DateTimeOffset Timestamp(string? value)
    {
        const DateTimeStyles utc=DateTimeStyles.AssumeUniversal|DateTimeStyles.AdjustToUniversal;
        if(DateTimeOffset.TryParseExact(value,"yyyyMMddHHmmss",CultureInfo.InvariantCulture,utc,out var compact))return compact;
        if(value?.EndsWith('Z')==true&&DateTimeOffset.TryParse(value,CultureInfo.InvariantCulture,utc,out var iso))return iso;
        throw new InvalidDataException("Horário UTC de aquisição FCI ausente ou inválido.");
    }

    static ushort Count(double value,string field)
    {
        if(value<0||value>65535||value!=Math.Truncate(value))throw new InvalidDataException($"Contagem FCI inválida em {field}.");
        return (ushort)value;
    }

    static Handle Dataset(long file,string path,bool allowJpegLs=false)
    {
        // Check every link before opening a path. Do not follow links to other files.
        var link=new byte[64];
        for(var end=path.IndexOf('/',1);end>=0;end=path.IndexOf('/',end+1))Check(path[..end]);
        Check(path);
        var dataset=new Handle(Valid(H5Dopen2(file,path,0),"Variável FCI ausente: "+path),H5Dclose);
        try
        {
            using var settings=new Handle(Valid(H5Dget_create_plist(dataset.Id),"Dados HDF5 incompatíveis."),H5Pclose);
            int layout=H5Pget_layout(settings.Id);
            if(layout is <0 or >2||H5Pget_external_count(settings.Id)!=0)throw new InvalidDataException("Dados virtuais ou externos não são aceitos.");
            dataset.Compression=ReadFilters(settings.Id,layout,allowJpegLs);
            return dataset;
        }
        catch{dataset.Dispose();throw;}
        void Check(string name)
        {
            if(H5Lget_info1(file,name,link,0)<0||BitConverter.ToInt32(link)!=0)
                throw new InvalidDataException("Variável FCI ausente ou com referência indireta: "+name);
        }
    }

    static string? ReadFilters(long settings,int layout,bool allowJpegLs)
    {
        var count=H5Pget_nfilters(settings);
        if(count is <0 or >4)throw new InvalidDataException("Lista de filtros HDF5 incompatível.");
        string? compression=null;
        for(uint i=0;i<count;i++)
        {
            var parameters=new uint[16];
            nuint used=(nuint)parameters.Length;
            var filter=H5Pget_filter2(settings,i,out _,ref used,parameters,0,IntPtr.Zero,IntPtr.Zero);
            if(filter==1){compression="GZIP";continue;}
            if(filter is 2 or 3)continue;
            if(filter!=JpegLsFilter||!allowJpegLs||layout!=2||count!=1)
                throw new InvalidDataException("Filtro HDF5 não suportado neste campo FCI.");
            var dims=new ulong[2];
            if(H5Pget_chunk(settings,dims.Length,dims)!=2||dims[0] is <1 or >22272||dims[1] is <1 or >22272||
                dims[0]*dims[1]>MaximumPixels||used!=13||parameters[0]!=2||parameters[1]!=1||
                parameters[2]!=dims[0]||parameters[3]!=dims[1]||parameters[4] is <2 or >16||parameters[5]!=1)
                throw new InvalidDataException("Dimensões ou parâmetros JPEG-LS incompatíveis com o bloco FCI.");
            if(!jls.Value)throw new InvalidDataException("Filtro JPEG-LS 32018 indisponível no SatDump deste portátil.");
            compression="JPEG-LS";
        }
        return compression;
    }

    static ulong[] Shape(long dataset)
    {
        using var space=new Handle(Valid(H5Dget_space(dataset),"Dimensões HDF5 indisponíveis."),H5Sclose);
        var rank=H5Sget_simple_extent_ndims(space.Id);
        if(rank is <0 or >2)throw new InvalidDataException("Número de dimensões FCI incompatível.");
        var shape=new ulong[rank];
        Valid(H5Sget_simple_extent_dims(space.Id,shape,IntPtr.Zero),"Dimensões HDF5 indisponíveis.");
        return shape;
    }

    static double[] ReadNumbers(long dataset,int count)
    {
        var values=new double[count];
        Valid(H5DreadDoubles(dataset,Type("H5T_NATIVE_DOUBLE_g"),0,0,0,values),"Valores HDF5 incompatíveis.");
        return values;
    }

    static int Row(long file,string path)
    {
        using var dataset=Dataset(file,path);
        if(Shape(dataset.Id) is not ([] or [1]))throw new InvalidDataException("Índice de linha FCI não escalar.");
        var value=ReadNumbers(dataset.Id,1)[0];
        if(value<1||value>22272||value!=Math.Truncate(value))throw new InvalidDataException("Índice de linha FCI inválido.");
        return (int)value;
    }

    static double[] Axis(long file,string path,int count)
    {
        using var axis=Dataset(file,path);
        if(Shape(axis.Id) is not [var length]||length!=(ulong)count||Text(axis.Id,"units") is not ("rad" or "radian" or "radians"))
            throw new InvalidDataException("Eixo FCI em radianos ausente ou incompatível.");
        var scale=Attribute(axis.Id,"scale_factor")??1;
        var offset=Attribute(axis.Id,"add_offset")??0;
        var values=ReadNumbers(axis.Id,count);
        for(int i=0;i<values.Length;i++)
        {
            values[i]=values[i]*scale+offset;
            if(!double.IsFinite(values[i])||Math.Abs(values[i])>.5)throw new InvalidDataException("Ângulo de varredura fora da faixa.");
        }
        var direction=count>1?Math.Sign(values[1]-values[0]):0;
        for(int i=1;i<count;i++)if(direction==0||Math.Sign(values[i]-values[i-1])!=direction)
            throw new InvalidDataException("Coordenadas FCI sem ordenação monotônica.");
        return values;
    }

    static double? Attribute(long obj,string name)=>Numbers(obj,name,1)?[0];

    static double[]? Numbers(long obj,string name,int count)
    {
        if(H5Aexists(obj,name)<=0)return null;
        using var item=OpenAttribute(obj,name,count);
        var values=new double[count];
        Valid(H5AreadDoubles(item.Id,Type("H5T_NATIVE_DOUBLE_g"),values),"Atributo numérico HDF5 inválido: "+name);
        return values;
    }

    static Handle OpenAttribute(long obj,string name,int count)
    {
        var item=new Handle(Valid(H5Aopen(obj,name,0),"Atributo HDF5 ausente: "+name),H5Aclose);
        try
        {
            using var space=new Handle(Valid(H5Aget_space(item.Id),"Dimensões do atributo HDF5 indisponíveis."),H5Sclose);
            if(H5Sget_simple_extent_npoints(space.Id)!=count)throw new InvalidDataException("Dimensões do atributo inválidas: "+name);
            return item;
        }
        catch{item.Dispose();throw;}
    }

    static string? Text(long obj,string name)
    {
        if(H5Aexists(obj,name)<=0)return null;
        using var item=OpenAttribute(obj,name,1);
        using var type=new Handle(Valid(H5Aget_type(item.Id),"Tipo de texto HDF5 indisponível."),H5Tclose);
        if(H5Tget_class(type.Id)!=3)throw new InvalidDataException("Atributo HDF5 não textual: "+name);
        if(H5Tis_variable_str(type.Id)>0)
        {
            Valid(H5AreadPointer(item.Id,type.Id,out var pointer),"Texto HDF5 inválido.");
            if(pointer==IntPtr.Zero)return null;
            try
            {
                int length=0;
                while(length<256&&Marshal.ReadByte(pointer,length)!=0)length++;
                if(length==256)throw new InvalidDataException("Atributo textual FCI extenso demais.");
                return Marshal.PtrToStringUTF8(pointer,length)?.Trim();
            }
            finally{H5free_memory(pointer);}
        }
        var count=H5Tget_size(type.Id);
        if(count is <1 or >256)throw new InvalidDataException("Atributo textual FCI extenso demais.");
        var buffer=new byte[(int)count];
        Valid(H5Aread(item.Id,type.Id,buffer),"Texto HDF5 inválido.");
        return Encoding.UTF8.GetString(buffer).TrimEnd('\0',' ');
    }

    static void WritePreview(string path,ReadOnlySpan<ushort> pixels,int width,int height,ushort fill,ushort lower,ushort upper,
        ushort minimum,ushort maximum,CancellationToken cancel)
    {
        using var compressed=new MemoryStream();
        using(var zlib=new ZLibStream(compressed,CompressionLevel.Fastest,true))
        {
            var row=new byte[1+2*width];
            for(int y=0;y<height;y++)
            {
                cancel.ThrowIfCancellationRequested();
                for(int x=0;x<width;x++)
                {
                    var pixel=pixels[y*width+x];
                    var valid=pixel!=fill&&pixel>=lower&&pixel<=upper;
                    row[1+2*x]=!valid?(byte)0:maximum<=minimum?(byte)128:(byte)((pixel-minimum)*255/(maximum-minimum));
                    row[2+2*x]=valid?(byte)255:(byte)0;
                }
                zlib.Write(row);
            }
        }
        PngRaster.Write(path,width,height,8,4,compressed);
    }

    [DllImport(HdfName)] static extern int H5open();
    [DllImport(HdfName)] static extern int H5Eset_auto2(long stack,IntPtr callback,IntPtr data);
    [DllImport(HdfName)] static extern int H5PLset_loading_state(uint mask);
    [DllImport(HdfName)] static extern long H5Fopen([MarshalAs(UnmanagedType.LPUTF8Str)] string name,uint flags,long access);
    [DllImport(HdfName)] static extern int H5Fclose(long file);
    [DllImport(HdfName)] static extern int H5Lget_info1(long file,string name,[Out] byte[] info,long access);
    [DllImport(HdfName)] static extern long H5Dopen2(long file,string name,long access);
    [DllImport(HdfName)] static extern int H5Dclose(long dataset);
    [DllImport(HdfName)] static extern long H5Dget_type(long dataset);
    [DllImport(HdfName)] static extern long H5Dget_space(long dataset);
    [DllImport(HdfName)] static extern long H5Dget_create_plist(long dataset);
    [DllImport(HdfName)] static extern int H5Pget_layout(long settings);
    [DllImport(HdfName)] static extern int H5Pget_external_count(long settings);
    [DllImport(HdfName)] static extern int H5Pget_nfilters(long settings);
    [DllImport(HdfName)] static extern int H5Pget_chunk(long settings,int count,[Out] ulong[] dims);
    [DllImport(HdfName)] static extern int H5Pget_filter2(long settings,uint index,out uint flags,ref nuint count,
        [Out] uint[] values,nuint nameLength,IntPtr name,IntPtr config);
    [DllImport(HdfName)] static extern int H5Zfilter_avail(int filter);
    [DllImport(HdfName)] static extern int H5Pclose(long settings);
    [DllImport(HdfName)] static extern int H5Dread(long dataset,long type,long memory,long file,long transfer,[Out] byte[] data);
    [DllImport(HdfName,EntryPoint="H5Dread")] static extern int H5DreadDoubles(long dataset,long type,long memory,long file,long transfer,[Out] double[] data);
    [DllImport(HdfName)] static extern int H5Sclose(long space);
    [DllImport(HdfName)] static extern int H5Sget_simple_extent_ndims(long space);
    [DllImport(HdfName)] static extern int H5Sget_simple_extent_dims(long space,[Out] ulong[] dims,IntPtr maximum);
    [DllImport(HdfName)] static extern long H5Sget_simple_extent_npoints(long space);
    [DllImport(HdfName)] static extern int H5Aexists(long obj,string name);
    [DllImport(HdfName)] static extern long H5Aopen(long obj,string name,long access);
    [DllImport(HdfName)] static extern long H5Aget_space(long attribute);
    [DllImport(HdfName)] static extern long H5Aget_type(long attribute);
    [DllImport(HdfName)] static extern int H5Aclose(long attribute);
    [DllImport(HdfName)] static extern int H5Aread(long attribute,long type,[Out] byte[] data);
    [DllImport(HdfName,EntryPoint="H5Aread")] static extern int H5AreadDoubles(long attribute,long type,[Out] double[] data);
    [DllImport(HdfName,EntryPoint="H5Aread")] static extern int H5AreadPointer(long attribute,long type,out IntPtr data);
    [DllImport(HdfName)] static extern int H5Tclose(long type);
    [DllImport(HdfName)] static extern int H5Tget_class(long type);
    [DllImport(HdfName)] static extern int H5Tget_sign(long type);
    [DllImport(HdfName)] static extern nuint H5Tget_size(long type);
    [DllImport(HdfName)] static extern int H5Tis_variable_str(long type);
    [DllImport(HdfName)] static extern int H5free_memory(IntPtr memory);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern IntPtr AddDllDirectory(string directory);
    [DllImport("kernel32.dll")] static extern bool RemoveDllDirectory(IntPtr cookie);
}
