using System.Text.Json;

sealed class ReceiverBridges(string path)
{
    readonly object gate=new();
    static readonly string[] Ids=["gqrx","sdrpp","sdrangel","openwebrx"];
    HashSet<string> Disabled()
    {
        if(!File.Exists(path))return new(StringComparer.Ordinal);
        var values=JsonSerializer.Deserialize<string[]>(File.ReadAllText(path));
        if(values==null || values.Any(id=>!Ids.Contains(id)))throw new InvalidDataException("Configuração de pontes inválida.");
        return new(values,StringComparer.Ordinal);
    }
    public Dictionary<string,bool> State()
    {
        lock(gate)
        {
            var disabled=Disabled();
            return Ids.ToDictionary(id=>id,id=>!disabled.Contains(id));
        }
    }
    public void Set(string id,bool enabled)
    {
        if(!Ids.Contains(id))throw new ArgumentException("Ponte desconhecida.");
        lock(gate)
        {
            var disabled=Disabled();
            if(enabled)disabled.Remove(id);else disabled.Add(id);
            var staging=path+"."+Guid.NewGuid().ToString("N")+".tmp";
            try{
                File.WriteAllText(staging,JsonSerializer.Serialize(disabled));
                File.Move(staging,path,true);
            }finally{File.Delete(staging);}
        }
    }
}
