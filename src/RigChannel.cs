using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Globalization;

sealed record RigChannel(long FrequencyHz,string Mode,int WidthHz,bool? Stereo)
{
    public static async Task<RigChannel> Read(bool sdrpp,CancellationToken cancellation)
    {
        string receiver=sdrpp?"SDR++":"Gqrx";
        using var deadline=CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        deadline.CancelAfter(TimeSpan.FromSeconds(3));
        using var socket=new TcpClient();
        await socket.ConnectAsync(IPAddress.Loopback,sdrpp?4532:7356,deadline.Token);
        using var stream=socket.GetStream();
        async Task<string> Line()
        {
            var buffer=new byte[1];
            var line=new StringBuilder();
            while(line.Length<64)
            {
                await stream.ReadExactlyAsync(buffer,deadline.Token);
                if(buffer[0]==10)return line.ToString().TrimEnd('\r');
                if(buffer[0]>127)break;
                line.Append((char)buffer[0]);
            }
            throw new InvalidDataException($"Resposta incompatível do {receiver}.");
        }
        async Task<long> Frequency()
        {
            await stream.WriteAsync("f\n"u8.ToArray(),deadline.Token);
            if(!long.TryParse(await Line(),NumberStyles.None,CultureInfo.InvariantCulture,out long value)||value is <1000000 or >6000000000)
                throw new InvalidDataException($"Frequência {receiver} fora da faixa da estação.");
            return value;
        }
        long frequency=await Frequency();
        await stream.WriteAsync("m\n"u8.ToArray(),deadline.Token);
        string detector=await Line();
        string mode=detector switch {
            "FM" or "NFM"=>"FM","WFM" or "WFM_ST"=>"WFM","DSB" when sdrpp=>"DSB","AMS"=>"SAM","CWL" or "CWR"=>"CW-R","CW" or "CWU"=>"CW","AM" or "USB" or "LSB"=>detector,
            _=>throw new InvalidDataException($"Modo {receiver} incompatível.")
        };
        if(!int.TryParse(await Line(),NumberStyles.None,CultureInfo.InvariantCulture,out int width)||width is <200 or >220000)
            throw new InvalidDataException($"Largura de filtro {receiver} incompatível.");
        if(await Frequency()!=frequency)throw new InvalidDataException($"A sintonia {receiver} mudou durante a leitura. Tente novamente.");
        return new(frequency,mode,width,sdrpp?null:detector=="WFM_ST");
    }
}
