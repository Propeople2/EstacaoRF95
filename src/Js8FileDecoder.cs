using System.Globalization;
using System.Text;

sealed record Js8Frame(int Submode,double AudioHz,double TimeOffset,int SnrDb,double Quality,int Flags,string Code,
    string Kind,string Text);

static class Js8FileDecoder
{
    public static int Seconds(string mode) => mode switch {"A"=>15,"B"=>10,"C"=>6,"E"=>30,_=>0};

    public static async Task<object> Decode(RadioTools tools,string mode,int low,int high,Stream input,int length,
        CancellationToken cancellation)
    {
        var file=Path.Combine(Path.GetTempPath(),$"rf95-js8-{Guid.NewGuid():N}.pcm");
        try
        {
            var pcm=new byte[length];
            await input.ReadExactlyAsync(pcm,cancellation);
            await File.WriteAllBytesAsync(file,pcm,cancellation);
            var raw=await tools.RunBinary("js8-receive",
                [mode,low.ToString(CultureInfo.InvariantCulture),high.ToString(CultureInfo.InvariantCulture),file],
                256_000,TimeSpan.FromSeconds(25),cancellation);
            var rows=new List<Js8Frame>();
            foreach(var line in Encoding.UTF8.GetString(raw).Split('\n',StringSplitOptions.RemoveEmptyEntries))
            {
                var fields=line.TrimEnd('\r').Split('\t');
                if(fields.Length!=9||fields[6].Length!=12||!fields[6].All(c=>char.IsAsciiLetterOrDigit(c)||c is '-' or '+')||
                    fields[7] is not ("" or "data" or "directed" or "compound" or "compound-directed" or "cq" or "heartbeat")||
                    fields[8].Length>512||
                    !int.TryParse(fields[0],out var submode)||submode is not (0 or 1 or 2 or 4)||
                    !Number(fields[1],out var frequency)||frequency<low-5||frequency>high+5||
                    !Number(fields[2],out var offset)||!int.TryParse(fields[3],out var snr)||
                    !Number(fields[4],out var quality)||!int.TryParse(fields[5],out var flags)||flags is <0 or >7)continue;
                rows.Add(new Js8Frame(submode,frequency,offset,snr,quality,flags,fields[6],fields[7],fields[8]));
            }
            return new {mode,seconds=Seconds(mode),lowHz=low,highHz=high,frames=rows};
        }
        finally{File.Delete(file);}
    }

    static bool Number(string input,out double value) =>
        double.TryParse(input,NumberStyles.Float,CultureInfo.InvariantCulture,out value)&&double.IsFinite(value);
}
