using System.Buffers.Binary;

static class PngRaster
{
    static readonly uint[] crcTable=Enumerable.Range(0,256).Select(value=>
    {
        var crc=(uint)value;
        for(int bit=0;bit<8;bit++)crc=(crc>>1)^(0xedb88320u*(crc&1));
        return crc;
    }).ToArray();

    public static void Write(string path,int width,int height,byte depth,byte color,MemoryStream compressed)
    {
        using var output=File.Create(path);
        output.Write(new byte[]{137,80,78,71,13,10,26,10});
        var header=new byte[13];
        BinaryPrimitives.WriteInt32BigEndian(header,width);
        BinaryPrimitives.WriteInt32BigEndian(header.AsSpan(4),height);
        header[8]=depth;
        header[9]=color;
        WriteChunk(output,"IHDR"u8,header);
        WriteChunk(output,"IDAT"u8,compressed.GetBuffer().AsSpan(0,(int)compressed.Length));
        WriteChunk(output,"IEND"u8,[]);
    }

    static void WriteChunk(Stream output,ReadOnlySpan<byte> type,ReadOnlySpan<byte> data)
    {
        Span<byte> word=stackalloc byte[4];
        BinaryPrimitives.WriteInt32BigEndian(word,data.Length);
        output.Write(word);
        output.Write(type);
        output.Write(data);
        var crc=uint.MaxValue;
        foreach(var value in type)crc=(crc>>8)^crcTable[(crc^value)&255];
        foreach(var value in data)crc=(crc>>8)^crcTable[(crc^value)&255];
        BinaryPrimitives.WriteUInt32BigEndian(word,~crc);
        output.Write(word);
    }
}
