using System.Buffers.Binary;

static class Pcm16Wave
{
    public static byte[] Mono(int bytes,int sampleRate)=>Create(bytes,sampleRate,1);
    public static byte[] Create(int bytes,int sampleRate,int channels)
    {
        var wave=new byte[44+bytes];
        "RIFF"u8.CopyTo(wave);
        BinaryPrimitives.WriteInt32LittleEndian(wave.AsSpan(4),36+bytes);
        "WAVEfmt "u8.CopyTo(wave.AsSpan(8));
        BinaryPrimitives.WriteInt32LittleEndian(wave.AsSpan(16),16);
        BinaryPrimitives.WriteInt16LittleEndian(wave.AsSpan(20),1);
        BinaryPrimitives.WriteInt16LittleEndian(wave.AsSpan(22),(short)channels);
        BinaryPrimitives.WriteInt32LittleEndian(wave.AsSpan(24),sampleRate);
        BinaryPrimitives.WriteInt32LittleEndian(wave.AsSpan(28),sampleRate*2*channels);
        BinaryPrimitives.WriteInt16LittleEndian(wave.AsSpan(32),(short)(2*channels));
        BinaryPrimitives.WriteInt16LittleEndian(wave.AsSpan(34),16);
        "data"u8.CopyTo(wave.AsSpan(36));
        BinaryPrimitives.WriteInt32LittleEndian(wave.AsSpan(40),bytes);
        return wave;
    }
}
