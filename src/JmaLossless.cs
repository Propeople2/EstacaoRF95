using System.Buffers.Binary;

// JMA HRIT profile: single-component lossless JPEG, 16 bits, predictor 4.
internal static class JmaLossless
{
    static InvalidDataException Invalid() => new("JPEG sem perdas HRIT truncado ou fora do perfil JMA suportado.");

    public static byte[] Decode(byte[] data, int offset, int width, int height)
    {
        int position = offset;
        int Next()
        {
            if (position >= data.Length) throw Invalid();
            return data[position++];
        }
        int Word() => (Next() << 8) | Next();
        if (Word() != 0xffd8 || Word() != 0xffc3 || Word() != 11 ||
            Next() != 16 || Word() != height || Word() != width || Next() != 1)
            throw Invalid();
        int component = Next();
        if (Next() != 0x11 || Next() != 0 || Word() != 0xffc4) throw Invalid();
        int length = Word();
        int table = Next();
        if (table > 3) throw Invalid();
        var counts = new int[17];
        for (int i = 1; i <= 16; i++) counts[i] = Next();
        int total = counts.Sum();
        if (total == 0 || total > 17 || length != 19 + total) throw Invalid();
        var symbols = new int[total];
        for (int i = 0; i < total; i++)
        {
            symbols[i] = Next();
            if (symbols[i] > 16) throw Invalid();
        }
        var first = new int[17];
        var bases = new int[17];
        for (int i = 1; i <= 16; i++)
        {
            first[i] = (first[i-1] + counts[i-1]) << 1;
            bases[i] = bases[i-1] + counts[i-1];
            if (first[i] + counts[i] >= (1 << i)) throw Invalid();
        }
        if (Word() != 0xffda || Word() != 8 || Next() != 1 || Next() != component ||
            Next() != table << 4 || Next() != 4 || Word() != 0) throw Invalid();
        int remaining = 0, current = 0;
        int Bit()
        {
            if (remaining == 0)
            {
                current = Next();
                if (current == 255 && Next() != 0) throw Invalid();
                remaining = 8;
            }
            return (current >> --remaining) & 1;
        }
        var raster = new byte[checked(width * height * 2)];
        var previous = new int[width];
        for (int y = 0, index = 0; y < height; y++)
        {
            int left = 0, diagonal = 0;
            for (int x = 0; x < width; x++, index += 2)
            {
                int code = 0, size = -1;
                for (int bits = 1; bits <= 16; bits++)
                {
                    code = (code << 1) | Bit();
                    int slot = code - first[bits];
                    if ((uint)slot >= counts[bits]) continue;
                    size = symbols[bases[bits] + slot];
                    break;
                }
                if (size < 0) throw Invalid();
                int delta = 0;
                if (size == 16) delta = -32768;
                else if (size > 0)
                {
                    for (int i = 0; i < size; i++) delta = (delta << 1) | Bit();
                    if (delta < (1 << (size-1))) delta -= (1 << size) - 1;
                }
                int above = previous[x];
                int predicted = y == 0 ? (x == 0 ? 32768 : left) : (x == 0 ? above : left + above - diagonal);
                left = (predicted + delta) & 65535;
                previous[x] = left;
                diagonal = above;
                BinaryPrimitives.WriteUInt16BigEndian(raster.AsSpan(index), (ushort)left);
            }
        }
        if (Word() != 0xffd9 || position != data.Length) throw Invalid();
        return raster;
    }
}
