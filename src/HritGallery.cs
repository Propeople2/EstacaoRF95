using System.Buffers.Binary;
using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;

sealed record GoesOrigin(int Vcid,int Apid,int FirstOffset,int Packets,int FrameGaps,SatelliteOrigin? Iq,Guid? CaduBatchId=null);
sealed record GoesAbiRaster(string Sector,int Band,DateTime ObservationUtc);
sealed record GoesImage(int Satellite,int SubId,int Parameter,string Annotation,int? ImageId,int? Sequence,int? MaxSegments,int? StartColumn,int? StartLine,GoesOrigin? Origin,int[]? RicePacketBytes=null,GoesAbiRaster? ExpandedAbi=null);
sealed record HritProduct(Guid Id, string Source, DateTime? HeaderUtc, int Width, int Height, string Thumbnail, int? BitsPerPixel=null, int? Segment=null, int? TotalSegments=null, int? FirstLine=null, int? GrayMin=null, int? GrayMax=null, bool LosslessJpeg=false,GoesImage? Goes=null);

sealed class HritGallery(string directory)
{
    static int U16(byte[] b,int offset) => BinaryPrimitives.ReadUInt16BigEndian(b.AsSpan(offset));
    static uint U32(byte[] b,int offset) => BinaryPrimitives.ReadUInt32BigEndian(b.AsSpan(offset));
    public HritProduct Import(byte[] b,string source,GoesOrigin? origin=null,int[]? riceRows=null,bool expandedAbiRaster=false)
    {
        if(b.Length<25 || b[0]!=0 || U16(b,1)!=16 || b[3]!=0)
            throw new InvalidDataException("O arquivo não contém um cabeçalho de imagem LRIT/HRIT.");
        uint header=U32(b,4);
        ulong dataBits=BinaryPrimitives.ReadUInt64BigEndian(b.AsSpan(8));
        if(header<25 || header>b.Length || riceRows==null&&(dataBits>(ulong)(b.Length-header)*8 || (dataBits+7)/8!=(ulong)(b.Length-header)))
            throw new InvalidDataException("Comprimento inválido ou segmento HRIT truncado.");
        int width=0,height=0,bits=0,compression=0;
        int? segment=null,totalSegments=null,firstLine=null,grayMin=null,grayMax=null;
        bool missionHeader=false;
        int? satellite=null,goesImage=null,goesSequence=null,goesMax=null,goesColumn=null,goesLine=null;
        int subId=0,parameter=0,noaaCompression=0,riceFlags=49,riceBlock=16;
        bool riceHeader=false;
        bool abiStructure=false;
        string annotation="";
        DateTime? utc=null;
        for(int i=16;i<header;)
        {
            if(header-i<3)throw new InvalidDataException("Cabeçalho HRIT incompleto.");
            int size=U16(b,i+1);
            if(size<3 || i+size>header)throw new InvalidDataException("Registro HRIT truncado.");
            switch(b[i])
            {
                case 1:
                    if(size!=9 || width!=0 || b[i+3] is not (8 or 10 or 12 or 16) || b[i+8]>1)
                        throw new InvalidDataException("Formato ou compressão de imagem HRIT incompatível.");
                    compression=b[i+8];
                    bits=b[i+3];width=U16(b,i+4);height=U16(b,i+6);
                    if(width==0 || height==0)throw new InvalidDataException("Dimensões HRIT inválidas.");
                    break;
                case 5:
                    if(size!=10 || utc!=null || b[i+3]!=0x40 || U32(b,i+6)>=86400000)
                        throw new InvalidDataException("Horário CDS inválido ou incompatível.");
                    utc=new DateTime(1958,1,1,0,0,0,DateTimeKind.Utc).AddDays(U16(b,i+4)).AddMilliseconds(U32(b,i+6));
                    break;
                case 4:
                    annotation=System.Text.Encoding.ASCII.GetString(b,i+3,size-3);
                    break;
                case 128:
                    if(size==17){
                        if(goesImage.HasValue||U16(b,i+11)==0)throw new InvalidDataException("Identificação de imagem GOES inválida.");
                        goesImage=U16(b,i+3);goesSequence=U16(b,i+5);goesColumn=U16(b,i+7);goesLine=U16(b,i+9);goesMax=U16(b,i+11);
                        break;
                    }
                    if(size!=7 || segment.HasValue || b[i+3]==0 || b[i+3]>b[i+4] || U16(b,i+5)==0)
                        throw new InvalidDataException("Identificação de segmento JMA inválida.");
                    segment=b[i+3];totalSegments=b[i+4];firstLine=U16(b,i+5);
                    missionHeader=true;
                    break;
                case 129:
                    if(size!=14||satellite.HasValue||!b.AsSpan(i+3,4).SequenceEqual("NOAA"u8)||U16(b,i+7) is <13 or >19)
                        throw new InvalidDataException("Produto de imagem NOAA incompatível.");
                    noaaCompression=b[i+13];
                    satellite=U16(b,i+7);subId=U16(b,i+9);parameter=U16(b,i+11);break;
                case 131 when size==7:
                    if(riceHeader||b[i+6]!=1)throw new InvalidDataException("Use uma linha por pacote Rice.");
                    riceHeader=true;riceFlags=U16(b,i+3);riceBlock=b[i+5];break;
                case 130 when (expandedAbiRaster||riceRows!=null) && b.AsSpan(i+3,size-3).StartsWith("ImageStruct "u8):
                    if(abiStructure)throw new InvalidDataException("Registro de estrutura GOES ABI repetido.");
                    abiStructure=true;
                    break;
                case 130: case 131: case 132:
                    missionHeader=true;
                    break;
                case 2: case 3: case 6: break;
                case 7: throw new InvalidDataException("Segmento com chave de cifragem.");
                default: throw new InvalidDataException($"Cabeçalho {b[i]} fora do perfil de imagem simples.");
            }
            i+=size;
        }
        bool rice=satellite.HasValue&&noaaCompression==1&&compression==1&&bits==8;
        ulong rasterBits=(ulong)width*(ulong)height*(uint)bits;
        GoesAbiRaster? expanded=null;
        if(abiStructure&&!expandedAbiRaster)
        {
            if(!rice||origin is null||satellite is <16 or >19)
                throw new InvalidDataException("Registro ImageStruct exige um segmento GOES ABI recebido.");
            ReadExpandedAbi(annotation,satellite!.Value);
        }
        if(expandedAbiRaster)
        {
            if(!rice||riceRows!=null||origin!=null||!riceHeader||!abiStructure||satellite is <16 or >19||
               width<1||height<1||dataBits!=rasterBits||dataBits!=(ulong)(b.Length-header)*8)
                throw new InvalidDataException("Escolha um LRIT GOES ABI já descomprimido, com raster completo de 8 bits.");
            expanded=ReadExpandedAbi(annotation,satellite!.Value);
        }
        else if(rice!=(riceRows!=null)||riceHeader&&!rice)
            throw new InvalidDataException("Para Rice no ar, use o CADU com os limites originais. Para um arquivo já descomprimido, use Raster GOES ABI.");
        if(goesImage.HasValue&&!satellite.HasValue||satellite.HasValue&&(missionHeader||!rice&&(compression!=0||noaaCompression!=0)))
            throw new InvalidDataException("Cabeçalhos de missão ou compressão GOES incompatíveis.");
        if(missionHeader && (!segment.HasValue || !annotation.StartsWith("IMG_DK",StringComparison.Ordinal)))
            throw new InvalidDataException("Perfil dos cabeçalhos de missão não reconhecido.");
        if(width==0 || (long)width*height>16_777_216 || (compression==0 && rasterBits!=dataBits))
            throw new InvalidDataException("Raster incompatível com as dimensões e a profundidade.");
        byte[] original=b;
        if(rice&&expanded==null){
            if(dataBits!=rasterBits&&dataBits!=(ulong)(b.Length-header)*8)
                throw new InvalidDataException("Comprimento Rice incompatível com o raster.");
            b=GoesRice.Decode(b,(int)header,width,height,riceFlags,riceBlock,riceRows!);header=0;
        }
        else if(compression==1&&expanded==null)
        {
            if(!missionHeader || bits!=16 || dataBits%8!=0)throw new InvalidDataException("Perfil HRIT comprimido incompatível.");
            b=JmaLossless.Decode(original,(int)header,width,height);
            header=0;
        }
        int padding=(int)((8-rasterBits%8)%8);
        if(padding>0 && (b[^1]&((1<<padding)-1))!=0)
            throw new InvalidDataException("Preenchimento final incompatível com o raster contínuo.");
        var preview=new byte[width*height];
        if(bits==8) Array.Copy(b,(int)header,preview,0,preview.Length);
        else if(bits==16)
        {
            int min=65535,max=0;
            for(int n=0;n<preview.Length;n++)
            {
                int sample=U16(b,(int)header+2*n);
                min=Math.Min(min,sample);max=Math.Max(max,sample);
            }
            grayMin=min;grayMax=max;
            if(max>min)
                for(int n=0;n<preview.Length;n++)
                    preview[n]=(byte)(((U16(b,(int)header+2*n)-min)*255+(max-min)/2)/(max-min));
        }
        else
        {
            int index=(int)header,available=0,reservoir=0,mask=(1<<bits)-1;
            for(int n=0;n<preview.Length;n++)
            {
                while(available<bits){reservoir=(reservoir<<8)|b[index++];available+=8;}
                available-=bits;
                int sample=(reservoir>>available)&mask;
                preview[n]=(byte)((sample*255+mask/2)/mask);
                reservoir&=(1<<available)-1;
            }
        }
        var id=Guid.NewGuid();
        var folder=Path.Combine(directory,id.ToString("N"));
        var staging=folder+".partial";
        var thumb=Bitmap(preview,0,width,height,Math.Min(1,96d/Math.Max(width,height)));
        var goes=satellite is int sat?new GoesImage(sat,subId,parameter,annotation,goesImage,goesSequence,goesMax,goesColumn,goesLine,origin,riceRows,expanded):null;
        var product=new HritProduct(id,source,utc,width,height,"data:image/bmp;base64,"+Convert.ToBase64String(thumb),bits,segment,totalSegments,firstLine,grayMin,grayMax,compression==1&&!rice,goes);
        Directory.CreateDirectory(staging);
        try
        {
            File.WriteAllBytes(Path.Combine(staging,"original.hrit"),original);
            if(compression==1&&!rice)File.WriteAllBytes(Path.Combine(staging,"amostras.u16be"),b);
            File.WriteAllBytes(Path.Combine(staging,"imagem.bmp"),Bitmap(preview,0,width,height,1));
            File.WriteAllText(Path.Combine(staging,"produto.json"),JsonSerializer.Serialize(product));
            Directory.Move(staging,folder);
            return product;
        }
        finally {if(Directory.Exists(staging))Directory.Delete(staging,true);}
    }
    static GoesAbiRaster ReadExpandedAbi(string annotation,int satellite)
    {
        if(annotation.Length>255)throw new InvalidDataException("Anotação GOES ABI inválida.");
        var match=Regex.Match(annotation,@"\AOR_ABI-L2-CMIP(?<sector>M[12]|F|C)-M[0-9]{1,2}C(?<band>[0-9]{2})_G(?<sat>[0-9]{2})_s(?<start>[0-9]{14})_e[0-9]{14}_c[0-9]{14}\.lrit\z",
            RegexOptions.CultureInvariant);
        if(!match.Success||int.Parse(match.Groups["sat"].Value)!=satellite||
           !int.TryParse(match.Groups["band"].Value,out int band)||band is <1 or >16)
            throw new InvalidDataException("A anotação não identifica um raster GOES ABI compatível.");
        string stamp=match.Groups["start"].Value;
        int year=int.Parse(stamp[..4]),day=int.Parse(stamp[4..7]),hour=int.Parse(stamp[7..9]),
            minute=int.Parse(stamp[9..11]),second=int.Parse(stamp[11..13]),tenths=stamp[13]-'0';
        if(year is <2000 or >2099||day<1||day>(DateTime.IsLeapYear(year)?366:365)||hour>=24||minute>=60||second>=60)
            throw new InvalidDataException("Hora de observação inválida na anotação GOES ABI.");
        var utc=new DateTime(year,1,1,hour,minute,second,tenths*100,DateTimeKind.Utc).AddDays(day-1);
        return new GoesAbiRaster(match.Groups["sector"].Value,band,utc);
    }
    public IEnumerable<HritProduct?> List() => Directory.Exists(directory)
        ? Directory.EnumerateDirectories(directory).Where(p=>Guid.TryParseExact(Path.GetFileName(p),"N",out _))
            .OrderByDescending(Directory.GetCreationTimeUtc).Select(p=>JsonSerializer.Deserialize<HritProduct>(File.ReadAllText(Path.Combine(p,"produto.json"))))
        : [];
    public string Original(Guid id)=>Path.Combine(directory,id.ToString("N"),"original.hrit");
    public string Decoded(Guid id)=>Path.Combine(directory,id.ToString("N"),"amostras.u16be");
    public string Image(Guid id)=>Path.Combine(directory,id.ToString("N"),"imagem.bmp");

    public object AbiGrid(Guid id)
    {
        var path=Original(id);
        var product=JsonSerializer.Deserialize<HritProduct>(File.ReadAllText(Path.Combine(Path.GetDirectoryName(path)!,"produto.json")));
        if(product is null)throw new InvalidDataException("Segmento GOES ausente.");
        return new {product.Width,product.Height,grid=ReadAbiGrid(product)};
    }

    GoesAbiGrid ReadAbiGrid(HritProduct product)
    {
        if(product.Goes is not {} goes || product.BitsPerPixel!=8 ||
           (goes.ExpandedAbi is null && goes.Origin is null))
            throw new InvalidDataException("Escolha um raster GOES ABI importado ou recebido.");
        if(goes.ExpandedAbi is null)ReadExpandedAbi(goes.Annotation,goes.Satellite);
        using var input=File.OpenRead(Original(product.Id));
        var header=ReadSecondaryHeaders(input);
        var rice=goes.RicePacketBytes;
        if(rice!=null&&(rice.Length!=product.Height||rice.Any(size=>size<=0)))
            throw new InvalidDataException("Linhas Rice armazenadas não correspondem ao segmento.");
        long rasterLength=rice?.Sum(size=>(long)size)??(long)product.Width*product.Height;
        if(input.Length!=16L+header.Length+rasterLength)
            throw new InvalidDataException("O raster GOES armazenado está incompleto.");
        GoesAbiGrid? grid=null;
        for(int i=0;i<header.Length;)
        {
            if(header.Length-i<3)throw new InvalidDataException("Registro GOES incompleto.");
            int size=U16(header,i+1);
            if(size<3||size>header.Length-i)throw new InvalidDataException("Registro GOES inválido.");
            if(header[i]==2)
            {
                if(grid!=null || (grid=GoesAbiNavigation.ReadGrid(header.AsSpan(i+3,size-3))) is null)
                    throw new InvalidDataException("Grade de navegação ABI inválida ou duplicada.");
            }
            i+=size;
        }
        if(grid==null || !grid.Fits(product.Width,product.Height))
            throw new InvalidDataException("Grade de navegação ABI ausente ou fora dos limites.");
        return grid;
    }

    public object ExpandedAbiSample(Guid id,int column,int row)
    {
        var path=Original(id);
        var product=JsonSerializer.Deserialize<HritProduct>(File.ReadAllText(Path.Combine(Path.GetDirectoryName(path)!,"produto.json")));
        if(product?.Goes?.ExpandedAbi is not {} abi)
            throw new InvalidDataException("Escolha um raster GOES ABI importado.");
        if(column<1||column>product.Width||row<1||row>product.Height)
            throw new InvalidDataException("Coluna ou linha fora do raster.");
        using var input=File.OpenRead(path);
        var header=ReadSecondaryHeaders(input);
        if(input.Length!=16L+header.Length+(long)product.Width*product.Height)
            throw new InvalidDataException("O raster GOES armazenado está incompleto.");
        string? definition=null;
        GoesAbiLocation? navigation=null;
        bool hasNavigation=false;
        for(int i=0;i<header.Length;)
        {
            if(header.Length-i<3)throw new InvalidDataException("Registro GOES incompleto.");
            int size=U16(header,i+1);
            if(size<3||size>header.Length-i)throw new InvalidDataException("Registro GOES inválido.");
            if(header[i]==2){
                navigation=hasNavigation?null:GoesAbiNavigation.Locate(header.AsSpan(i+3,size-3),column,row);
                hasNavigation=true;
            }
            if(header[i]==3){
                if(definition!=null||size>8192)throw new InvalidDataException("Tabela GOES inválida ou duplicada.");
                definition=System.Text.Encoding.ASCII.GetString(header,i+3,size-3);
            }
            i+=size;
        }
        bool infrared=abi.Band>=7;
        string quantity=infrared?"toa_brightness_temperature":"toa_lambertian_equivalent_albedo_multiplied_by_cosine_solar_zenith_angle";
        string unit=infrared?"K":"1";
        var fields=(definition??"").Split(['\r','\n'],StringSplitOptions.TrimEntries|StringSplitOptions.RemoveEmptyEntries);
        if(fields.FirstOrDefault()!="$HALFTONE:=8"||!fields.Contains("_NAME:="+quantity)||!fields.Contains("_UNIT:="+unit))
            throw new InvalidDataException("O arquivo não informa uma calibração ABI reconhecida para o canal.");
        var lookup=new Dictionary<byte,double>();
        foreach(string field in fields.Skip(1)){
            if(field.StartsWith('_'))continue;
            var pair=field.Split(":=");
            if(pair.Length!=2||!byte.TryParse(pair[0],NumberStyles.None,CultureInfo.InvariantCulture,out byte index)||
               !double.TryParse(pair[1],NumberStyles.Float,CultureInfo.InvariantCulture,out double value)||
               !double.IsFinite(value)||value<0||value>(infrared?500:2)||!lookup.TryAdd(index,value))
                throw new InvalidDataException("Identificador ou valor de calibração GOES inválido.");
        }
        if(lookup.Count!=256)throw new InvalidDataException("A calibração deve cobrir as 256 contagens do raster GOES.");
        input.Position=16L+header.Length+(long)(row-1)*product.Width+column-1;
        int raw=input.ReadByte();
        if(raw<0)throw new InvalidDataException("Pixel ausente do raster.");
        return new {product.Id,product.Source,product.HeaderUtc,abi.ObservationUtc,abi.Band,abi.Sector,column,row,
            rawCount=raw,quantity,unit,value=lookup[(byte)raw],navigation};
    }

    public (byte[] Image,string Scene,int Width,int Height,GoesAbiGrid? Grid) GoesMosaic(Guid id)
    {
        var products=List().OfType<HritProduct>().Where(p=>p.Goes?.ImageId is not null).ToArray();
        var selected=products.FirstOrDefault(p=>p.Id==id);
        if(selected?.Goes is not {} target || selected.BitsPerPixel!=8)
            throw new InvalidDataException("Selecione um segmento GOES de 8 bits.");
        var origin=target.Origin?.Iq;
        var caduBatch=target.Origin?.CaduBatchId;
        if(selected.HeaderUtc is null&&origin is null&&caduBatch is null)
            throw new InvalidDataException("A cena GOES precisa do UTC do cabeçalho, de um recorte I/Q ou de uma importação CADU em comum.");
        var extent=GoesExtent(selected);
        int width=extent.Width,height=extent.Height;
        long area=(long)width*height;
        if(width==0||height==0||area>36_000_000||target.MaxSegments is not (>=1 and <=2048))
            throw new InvalidDataException("Dimensões ou contagem da cena GOES fora do limite.");
        var parts=new SortedDictionary<int,(HritProduct Product,int Column,int Line)>();
        GoesAbiGrid? mosaicGrid=null;
        bool allGridsAgree=true;
        foreach(var p in products)
        {
            var part=p.Goes!;
            bool sameObservation=selected.HeaderUtc is {} time?p.HeaderUtc==time:
                p.HeaderUtc is null&&(origin is not null?origin==part.Origin?.Iq:caduBatch==part.Origin?.CaduBatchId);
            if(part.ImageId!=target.ImageId||part.Satellite!=target.Satellite||part.SubId!=target.SubId||part.Parameter!=target.Parameter||!sameObservation)
                continue;
            if(p.BitsPerPixel!=8||part.MaxSegments!=target.MaxSegments||GoesExtent(p)!=extent||
                part.Sequence is not int sequence||part.StartColumn is not int x||part.StartLine is not int y||
                x<0||y<0||p.Width<=0||p.Height<=0||x+p.Width>width||y+p.Height>height)
                throw new InvalidDataException("Segmentos GOES com dimensões ou posição incompatíveis.");
            if(allGridsAgree)
            {
                try
                {
                    var local=ReadAbiGrid(p);
                    var global=local with {XOrigin=local.XOrigin-x*local.XStep,YOrigin=local.YOrigin-y*local.YStep};
                    mosaicGrid??=global;
                    allGridsAgree=global.LongitudeOrigin==mosaicGrid.LongitudeOrigin&&
                        global.XStep==mosaicGrid.XStep&&global.YStep==mosaicGrid.YStep&&
                        Math.Abs(global.XOrigin-mosaicGrid.XOrigin)<1e-12&&Math.Abs(global.YOrigin-mosaicGrid.YOrigin)<1e-12&&
                        global.Fits(width,height)&&part.Annotation==target.Annotation;
                }
                catch(InvalidDataException){allGridsAgree=false;}
            }
            if(parts.TryGetValue(sequence,out var previous))
            {
                if(previous.Column!=x||previous.Line!=y||!SameRaster(previous.Product.Id,p.Id))
                    throw new InvalidDataException($"Segmento GOES {sequence} tem duas versões diferentes.");
                continue;
            }
            parts.Add(sequence,(p,x,y));
        }
        int firstSequence=parts.Count==0?0:parts.Keys.First();
        if(parts.Count!=target.MaxSegments||firstSequence is not (0 or 1)||
            !parts.Keys.SequenceEqual(Enumerable.Range(firstSequence,parts.Count)))
            throw new InvalidDataException($"Cena GOES incompleta: {parts.Count} de {target.MaxSegments} segmentos, confira a sequência.");
        var tiles=parts.Values.ToArray();
        long covered=0;
        for(int i=0;i<tiles.Length;i++)
        {
            var (p,x,y)=tiles[i];
            covered+=(long)p.Width*p.Height;
            for(int j=0;j<i;j++)
            {
                var (q,a,b)=tiles[j];
                if(x<a+q.Width&&a<x+p.Width&&y<b+q.Height&&b<y+p.Height)
                    throw new InvalidDataException("Os segmentos GOES se sobrepõem.");
            }
        }
        if(covered!=area)throw new InvalidDataException("Os segmentos GOES deixam áreas sem dados.");
        var raster=new byte[area];
        foreach(var (p,x,y) in tiles)CopyGoesRaster(p,raster,width,x,y);
        return (Bitmap(raster,0,width,height,1),$"GOES-{target.Satellite}-{target.SubId}-{target.ImageId}",
            width,height,allGridsAgree?mosaicGrid:null);
    }

    (int Width,int Height) GoesExtent(HritProduct product)
    {
        using var input=File.OpenRead(Original(product.Id));
        var header=ReadSecondaryHeaders(input);
        for(int i=0;i<header.Length;)
        {
            if(header.Length-i<3)break;
            var size=U16(header,i+1);
            if(size<3||size>header.Length-i)break;
            if(header[i]==128&&size==17)return (U16(header,i+13),U16(header,i+15));
            i+=size;
        }
        throw new InvalidDataException("Cabeçalho de dimensões da cena GOES ausente.");
    }

    bool SameRaster(Guid a,Guid b)
    {
        using var left=File.OpenRead(Image(a));
        using var right=File.OpenRead(Image(b));
        return left.Length==right.Length&&System.Security.Cryptography.SHA256.HashData(left).AsSpan()
            .SequenceEqual(System.Security.Cryptography.SHA256.HashData(right));
    }

    void CopyGoesRaster(HritProduct product,byte[] raster,int width,int x,int y)
    {
        using var input=File.OpenRead(Image(product.Id));
        var header=new byte[1078];
        input.ReadExactly(header);
        int stride=(product.Width+3)&~3;
        if(!header.AsSpan(0,2).SequenceEqual("BM"u8)||BinaryPrimitives.ReadInt32LittleEndian(header.AsSpan(10))!=header.Length||
            BinaryPrimitives.ReadInt32LittleEndian(header.AsSpan(18))!=product.Width||
            BinaryPrimitives.ReadInt32LittleEndian(header.AsSpan(22))!=-product.Height||
            BinaryPrimitives.ReadUInt16LittleEndian(header.AsSpan(28))!=8||input.Length!=header.Length+(long)stride*product.Height)
            throw new InvalidDataException("Raster arquivado do segmento GOES incompatível.");
        var row=new byte[stride];
        for(int n=0;n<product.Height;n++)
        {
            input.ReadExactly(row);
            row.AsSpan(0,product.Width).CopyTo(raster.AsSpan((y+n)*width+x));
        }
    }

    public object InfraredSample(Guid id,int column,int row)
    {
        var path=Original(id);
        var product=JsonSerializer.Deserialize<HritProduct>(File.ReadAllText(Path.Combine(Path.GetDirectoryName(path)!,"produto.json")));
        if(product?.BitsPerPixel!=16 || product.FirstLine is not int first)
            throw new InvalidDataException("Escolha um segmento JMA infravermelho de 16 bits.");
        if(column<1 || column>product.Width || row<1 || row>product.Height)
            throw new InvalidDataException("Coluna ou linha fora do segmento.");
        using var input=File.OpenRead(path);
        var header=ReadSecondaryHeaders(input);
        long length=16L+header.Length;
        string? definition=null;
        for(int i=0;i<header.Length;)
        {
            if(header.Length-i<3)throw new InvalidDataException("Registro HRIT incompleto.");
            int size=U16(header,i+1);
            if(size<3||size>header.Length-i)throw new InvalidDataException("Registro HRIT inválido.");
            if(header[i]==3){
                if(definition!=null)throw new InvalidDataException("Tabela radiométrica duplicada.");
                definition=System.Text.Encoding.ASCII.GetString(header,i+3,size-3);
            }
            i+=size;
        }
        var fields=(definition??"").Split('\r',StringSplitOptions.TrimEntries|StringSplitOptions.RemoveEmptyEntries);
        if(fields.FirstOrDefault()!="$HALFTONE:=16"||!fields.Contains("_NAME:=INFRARED")||!fields.Contains("_UNIT:=KELVIN"))
            throw new InvalidDataException("O segmento não informa uma tabela infravermelha em kelvin.");
        var knots=new List<(int Count,double K)>();
        foreach(var field in fields.Skip(1)){
            if(field.StartsWith('_'))continue;
            var pair=field.Split(":=");
            if(pair.Length!=2||!ushort.TryParse(pair[0],System.Globalization.NumberStyles.None,System.Globalization.CultureInfo.InvariantCulture,out var count)||
                !double.TryParse(pair[1],System.Globalization.NumberStyles.Float,System.Globalization.CultureInfo.InvariantCulture,out var k)||
                !double.IsFinite(k)||k<=0||(knots.Count>0&&count<=knots[^1].Count))
                throw new InvalidDataException("Tabela radiométrica JMA inválida.");
            knots.Add((count,k));
        }
        if(knots.Count<2)throw new InvalidDataException("Tabela radiométrica insuficiente.");
        long offset=2L*((row-1)*product.Width+column-1);
        using var pixels=File.OpenRead(product.LosslessJpeg?Decoded(id):path);
        pixels.Position=(product.LosslessJpeg?0:length)+offset;
        var bytes=new byte[2];pixels.ReadExactly(bytes);
        int raw=U16(bytes,0);
        double? kelvin=null;
        if(raw!=65535){
            int i=knots.FindIndex(k=>k.Count>=raw);
            if(i>=0&&knots[i].Count==raw)kelvin=knots[i].K;
            else if(i>0){
                var a=knots[i-1];var b=knots[i];
                kelvin=a.K+(b.K-a.K)*(raw-a.Count)/(b.Count-a.Count);
            }
        }
        var timing=ReadTiming(header,first,product.Height);
        int cursor=0;
        var observation=TimeAtLine(first+row-1,timing.Marks,ref cursor);
        return new {product.Id,product.Source,product.Segment,product.HeaderUtc,column,row,sceneLine=first+row-1,
            acquisitionUtc=observation.Utc,acquisitionMethod=observation.Method,
            rawCount=raw,kelvin,unit="K",status=kelvin.HasValue?"calibrado":raw==65535?"sem dado":"fora da tabela"};
    }
    public object AcquisitionTimes(Guid id)
    {
        var folder=Path.GetDirectoryName(Original(id))!;
        var product=JsonSerializer.Deserialize<HritProduct>(File.ReadAllText(Path.Combine(folder,"produto.json")));
        if(product?.FirstLine is not int first || product.Segment is null)
            throw new InvalidDataException("O segmento não informa a primeira linha JMA.");
        using var input=File.OpenRead(Original(id));
        var timing=ReadTiming(ReadSecondaryHeaders(input),first,product.Height);
        if(timing.Marks.Count==0)throw new InvalidDataException("O segmento não contém horários de aquisição por linha.");
        var rows=new List<object>(product.Height);
        int next=0;
        for(int line=first;line<first+product.Height;line++){
            var (utc,method)=TimeAtLine(line,timing.Marks,ref next);
            rows.Add(new {line,utc,method});
        }
        // Match the archived image itself so the attribution survives a rename.
        string? segmentSha256=null;
        if(product.Width==2750 && product.Height==275 && product.HeaderUtc?.Date==new DateTime(2010,6,15)){
            input.Position=0;
            segmentSha256=Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(input)).ToLowerInvariant();
        }
        return new {product.Id,product.Source,product.Segment,product.HeaderUtc,segmentSha256,projection=timing.Projection,firstLine=first,referenceLines=timing.Marks.Count,rows};
    }
    static byte[] ReadSecondaryHeaders(Stream input)
    {
        var primary=new byte[16];input.ReadExactly(primary);
        var length=U32(primary,4);
        if(length<16||length>input.Length)throw new InvalidDataException("Cabeçalho HRIT truncado.");
        var header=new byte[length-16];input.ReadExactly(header);
        return header;
    }
    static (string? Projection,List<(int Line,decimal Day)> Marks) ReadTiming(byte[] bytes,int first,int height)
    {
        int end=bytes.Length;
        var marks=new List<(int Line,decimal Day)>();
        string? projection=null;
        for(int i=0;i<end;)
        {
            if(end>bytes.Length || end-i<3)throw new InvalidDataException("Cabeçalho de aquisição truncado.");
            int size=U16(bytes,i+1);
            if(size<3 || size>end-i)throw new InvalidDataException("Registro de aquisição truncado.");
            if(bytes[i]==2 && size==51)projection=System.Text.Encoding.ASCII.GetString(bytes,i+3,32).Trim();
            if(bytes[i]==131)
            {
                if(marks.Count!=0)throw new InvalidDataException("Tabela de horários duplicada.");
                var fields=System.Text.Encoding.ASCII.GetString(bytes,i+3,size-3).TrimEnd('\r','\n')
                    .Split('\r',StringSplitOptions.TrimEntries);
                for(int n=0;n<fields.Length;n+=2)
                {
                    if(n+1>=fields.Length || !fields[n].StartsWith("LINE:=") || !fields[n+1].StartsWith("TIME:=") ||
                        !int.TryParse(fields[n].AsSpan(6),out int line) ||
                        !decimal.TryParse(fields[n+1].AsSpan(6),System.Globalization.NumberStyles.AllowDecimalPoint,
                            System.Globalization.CultureInfo.InvariantCulture,out decimal day) ||
                        day is <0 or >200000 || line<first || line>=first+height ||
                        marks.Count>0 && (line<=marks[^1].Line || day<marks[^1].Day))
                        throw new InvalidDataException("Tabela JMA com linha ou horário incompatível.");
                    marks.Add((line,day));
                }
            }
            i+=size;
        }
        return (projection,marks);
    }
    static (DateTime? Utc,string Method) TimeAtLine(int line,List<(int Line,decimal Day)> marks,ref int next)
    {
        var epoch=new DateTime(1858,11,17,0,0,0,DateTimeKind.Utc);
        while(next<marks.Count && marks[next].Line<line)next++;
        decimal? day=null;
        string method="indisponível";
        if(next<marks.Count && marks[next].Line==line){day=marks[next].Day;method="cabeçalho";}
        else if(next>0 && next<marks.Count)
        {
            var a=marks[next-1];var b=marks[next];
            day=a.Day+(b.Day-a.Day)*(line-a.Line)/(b.Line-a.Line);
            method="interpolação linear";
        }
        DateTime? utc=day.HasValue?epoch.AddTicks((long)decimal.Round(day.Value*TimeSpan.TicksPerDay)):null;
        return (utc,method);
    }
    (string Scene,string Grid,int Offset) SceneHeader(HritProduct p)
    {
        using var input=File.OpenRead(Original(p.Id));
        var primary=new byte[16];
        input.ReadExactly(primary);
        var length=U32(primary,4);
        if(length<25 || length>input.Length || length>16777216)
            throw new InvalidDataException("Cabeçalho de cena inválido.");
        var header=new byte[length-16];
        input.ReadExactly(header);
        string scene="",grid="";
        for(int i=0;i<header.Length;)
        {
            if(i+3>header.Length)throw new InvalidDataException("Registro de cena incompleto.");
            var size=U16(header,i+1);
            if(size<3 || size>header.Length-i)throw new InvalidDataException("Registro de cena inválido.");
            if(header[i]==2)grid=Convert.ToHexString(header,i+3,size-3);
            if(header[i]==4)
            {
                var annotation=System.Text.Encoding.ASCII.GetString(header,i+3,size-3);
                var match=System.Text.RegularExpressions.Regex.Match(annotation,@"\A(IMG_DK[0-9]{2}[A-Z0-9]{3}_[0-9]{12})_([0-9]{3})\z");
                if(match.Success && int.Parse(match.Groups[2].Value)==p.Segment)scene=match.Groups[1].Value;
            }
            i+=size;
        }
        return (scene,grid,(int)length);
    }
    public (byte[] Image,string Scene) Mosaic(Guid id)
    {
        var products=List().OfType<HritProduct>().Where(p=>p.Segment.HasValue).ToList();
        var selected=products.Find(p=>p.Id==id) ?? throw new InvalidDataException("Selecione um segmento JMA.");
        var target=SceneHeader(selected);
        if(target.Scene.Length==0 || target.Grid.Length==0 || selected.BitsPerPixel!=16)
            throw new InvalidDataException("A cena precisa de identificação JMA, projeção e raster de 16 bits.");
        var parts=new SortedDictionary<int,(HritProduct Product,int Offset)>();
        foreach(var p in products)
        {
            var info=SceneHeader(p);
            if(info.Scene!=target.Scene)continue;
            if(info.Grid!=target.Grid || p.Width!=selected.Width || p.BitsPerPixel!=16 || p.TotalSegments!=selected.TotalSegments)
                throw new InvalidDataException("Os segmentos da cena têm geometrias incompatíveis.");
            var index=p.Segment!.Value;
            if(parts.TryGetValue(index,out var previous))
            {
                using var a=File.OpenRead(Original(previous.Product.Id));
                using var b=File.OpenRead(Original(p.Id));
                if(!System.Security.Cryptography.SHA256.HashData(a).SequenceEqual(System.Security.Cryptography.SHA256.HashData(b)))
                    throw new InvalidDataException($"Segmento {index} com duas versões diferentes.");
            }
            else parts.Add(index,(p,info.Offset));
        }
        if(parts.Count!=selected.TotalSegments)
            throw new InvalidDataException($"Cena incompleta. Disponíveis {parts.Count} de {selected.TotalSegments} segmentos.");
        int rows=0,min=65535,max=0;
        foreach(var (p,_) in parts.Values)
        {
            if(p.FirstLine!=rows+1)throw new InvalidDataException("Há lacuna ou sobreposição de linhas na cena.");
            rows+=p.Height;
            min=Math.Min(min,p.GrayMin!.Value);
            max=Math.Max(max,p.GrayMax!.Value);
        }
        if((long)rows*selected.Width>32_000_000)throw new InvalidDataException("Cena acima do limite de 32 milhões de pixels.");
        var pixels=new byte[rows*selected.Width];
        int pos=0;
        foreach(var (p,offset) in parts.Values)
        {
            var decoded=Decoded(p.Id);
            bool expanded=File.Exists(decoded);
            var bytes=File.ReadAllBytes(expanded?decoded:Original(p.Id));
            int start=expanded?0:offset;
            if(bytes.Length-start!=(long)p.Width*p.Height*2)throw new InvalidDataException("Segmento da galeria incompleto.");
            for(int i=start;i<bytes.Length;i+=2)
                pixels[pos++]=max==min?(byte)0:(byte)(((U16(bytes,i)-min)*255+(max-min)/2)/(max-min));
        }
        return (Bitmap(pixels,0,selected.Width,rows,1),target.Scene);
    }
    static byte[] Bitmap(byte[] src,int start,int width,int height,double scale)
    {
        int w=Math.Max(1,(int)(width*scale)),h=Math.Max(1,(int)(height*scale)),stride=(w+3)&~3;
        using var output=new MemoryStream(1078+stride*h);
        using var writer=new BinaryWriter(output);
        writer.Write((ushort)0x4d42);writer.Write(1078+stride*h);writer.Write(0);writer.Write(1078);
        writer.Write(40);writer.Write(w);writer.Write(-h);writer.Write((ushort)1);writer.Write((ushort)8);
        writer.Write(0);writer.Write(stride*h);writer.Write(0);writer.Write(0);writer.Write(256);writer.Write(0);
        for(int gray=0;gray<256;gray++)writer.Write(gray*0x010101);
        var row=new byte[stride];
        for(int y=0;y<h;y++)
        {
            int offset=start+(int)((long)y*height/h)*width;
            if(w==width)Array.Copy(src,offset,row,0,w);
            else for(int x=0;x<w;x++)row[x]=src[offset+(int)((long)x*width/w)];
            writer.Write(row);
        }
        return output.ToArray();
    }
}


