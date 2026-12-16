using System.Globalization;
using System.Text;
using System.Text.Json;

sealed class AviationFileDecoder(RadioTools tools)
{
    public static bool Accepts(string mode,long center,long channel,int rate,long? bytes)
    {
        if(bytes is null or < 1024 or > 16_000_000 || bytes % 2 != 0 ||
            rate is < 12_000 or > 2_400_000 || center is < 1_000_000 or > 6_000_000_000 ||
            channel is < 1_000_000 or > 6_000_000_000) return false;
        return mode switch
        {
            "hfdl" => channel <= 30_000_000 && rate % 12_000 == 0 && Math.Abs(center-channel)+3_000 <= rate*.45,
            "vdl2" => channel is >= 118_000_000 and <= 137_000_000 && rate % 105_000 == 0 &&
                Math.Abs(center-channel)+18_000 <= rate*.45,
            "uat" => center==978_000_000 && channel==center && rate>=2_083_334,
            _ => false
        };
    }

    public async Task<object> Decode(string mode,long center,long channel,int rate,Stream input,long length,CancellationToken cancellation)
    {
        var file=Path.Combine(Path.GetTempPath(),$"rf95-{Guid.NewGuid():N}.cs8");
        try
        {
            await using(var target=new FileStream(file,FileMode.CreateNew,FileAccess.Write,FileShare.None,65536,true))
            {
                await input.CopyToAsync(target,cancellation);
                if(target.Length!=length)throw new InvalidOperationException("O tamanho do I/Q não corresponde ao informado.");
            }
            var arguments=new[]{"decode",file,"-f","cs8","-m",mode,"-r",rate.ToString(CultureInfo.InvariantCulture),
                "-c",center.ToString(CultureInfo.InvariantCulture),"--channels",channel.ToString(CultureInfo.InvariantCulture)+"Hz",
                "--json","--decode-threads","2"};
            var output=await tools.RunBinary("xng",arguments,2_000_000,TimeSpan.FromSeconds(25),cancellation);
            var messages=new List<JsonElement>();
            foreach(var line in Encoding.UTF8.GetString(output).Split('\n',
                StringSplitOptions.RemoveEmptyEntries|StringSplitOptions.TrimEntries))
            {
                try
                {
                    using var document=JsonDocument.Parse(line);
                    var row=document.RootElement;
                    if(row.ValueKind==JsonValueKind.Object&&row.TryGetProperty("mode",out var decodedMode)&&
                        decodedMode.ValueKind==JsonValueKind.String&&decodedMode.GetString()==mode)
                        messages.Add(row.Clone());
                }
                catch(JsonException error)
                {
                    throw new InvalidOperationException("O xng retornou uma linha JSON inválida.",error);
                }
            }
            return new {engine="xng",mode,centerHz=center,channelHz=channel,rate,pairs=length/2,messages};
        }
        finally { File.Delete(file); }
    }
}
