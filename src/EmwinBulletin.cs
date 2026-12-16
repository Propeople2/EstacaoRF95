using System.Buffers.Binary;
using System.IO.Compression;
using System.Text;
using System.Text.RegularExpressions;

static class EmwinBulletin
{
    const int TextLimit=2*1024*1024;
    static ushort U16(byte[] b,int i)=>BinaryPrimitives.ReadUInt16BigEndian(b.AsSpan(i));
    static uint U32(byte[] b,int i)=>BinaryPrimitives.ReadUInt32BigEndian(b.AsSpan(i));

    public static object Read(byte[] b,string source)
    {
        if(b.Length<30||b[0]!=0||U16(b,1)!=16||b[3]!=2)
            throw new InvalidDataException("Escolha um produto LRIT/HRIT de texto (tipo 2).");
        uint end=U32(b,4);
        if(end<30||end>=b.Length||BinaryPrimitives.ReadUInt64BigEndian(b.AsSpan(8))!=(ulong)(b.Length-end)*8)
            throw new InvalidDataException("Comprimento do produto EMWIN incompatível.");
        int? product=null,subId=null,compression=null;
        DateTime? utc=null;
        string? annotation=null,member=null;
        for(int i=16;i<end;){
            if(end-i<3)throw new InvalidDataException("Cabeçalho EMWIN truncado.");
            int size=U16(b,i+1);
            if(size<3||i+size>end)throw new InvalidDataException("Comprimento de cabeçalho EMWIN inválido.");
            switch(b[i]){
                case 129:
                    if(size!=14||product!=null||!b.AsSpan(i+3,4).SequenceEqual("NOAA"u8))
                        throw new InvalidDataException("Identificação NOAA incompatível.");
                    product=U16(b,i+7);subId=U16(b,i+9);compression=b[i+13];break;
                case 4: annotation=Encoding.ASCII.GetString(b,i+3,size-3).TrimEnd('\0');break;
                case 5:
                    if(utc!=null||size!=10||b[i+3]!=64||U32(b,i+6)>=86400000)
                        throw new InvalidDataException("Horário CDS inválido.");
                    utc=new DateTime(1958,1,1,0,0,0,DateTimeKind.Utc).AddDays(U16(b,i+4)).AddMilliseconds(U32(b,i+6));break;
                case 7: throw new InvalidDataException("Produto com chave de cifragem.");
            }
            i+=size;
        }
        if(product is not (6 or 9))throw new InvalidDataException("Identificador fora do perfil EMWIN.");
        byte[] payload=b[(int)end..];
        if(compression==10)payload=Unpack(payload,out member);
        else if(compression!=0)throw new InvalidDataException("Compressão EMWIN incompatível.");
        if(payload.Length is 0 or >TextLimit||payload.Any(c=>c is <32 and not (1 or 3 or 9 or 10 or 12 or 13) or >126))
            throw new InvalidDataException("Conteúdo fora do perfil de boletim ASCII.");
        var text=Encoding.ASCII.GetString(payload);
        if(!text.Any(char.IsLetterOrDigit))throw new InvalidDataException("Boletim sem texto.");
        var heading=Regex.Match(text,@"(?:^|[\r\n])([A-Z]{4}\d{2} [A-Z]{4} \d{6}(?: [A-Z]{3})?)(?=[\r\n]|$)");
        return new {source,annotation,product,subId,compression,member,utc,bytes=payload.Length,
            heading=heading.Success?heading.Groups[1].Value:null,text};
    }

    static byte[] Unpack(byte[] payload,out string name)
    {
        using var stream=new MemoryStream(payload,false);
        using var zip=new ZipArchive(stream,ZipArchiveMode.Read);
        if(zip.Entries.Count!=1)throw new InvalidDataException("O produto deve conter um único boletim.");
        var entry=zip.Entries[0];
        if(entry.Name.Length==0||entry.Length is 0 or >TextLimit)throw new InvalidDataException("Tamanho do boletim ZIP incompatível.");
        name=entry.Name;
        var result=new byte[(int)entry.Length];
        using var input=entry.Open();
        try { input.ReadExactly(result); }
        catch(EndOfStreamException){throw new InvalidDataException("Boletim ZIP incompleto.");}
        if(input.ReadByte()!=-1)throw new InvalidDataException("Tamanho descompactado divergente.");
        uint crc=uint.MaxValue;
        foreach(byte value in result){
            crc^=value;
            for(int i=0;i<8;i++)crc=(crc>>1)^((crc&1)==1?0xedb88320u:0u);
        }
        if(~crc!=entry.Crc32)throw new InvalidDataException("CRC do boletim ZIP divergente.");
        return result;
    }
}
