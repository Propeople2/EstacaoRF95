using System.Globalization;
using System.Text.Json;

sealed record SensorPresenceRequest(DateTimeOffset NowUtc,SensorPresenceRule[]? Rules);
sealed record SensorPresenceRule(string Key,int Minutes,int AbsentMinutes,DateTimeOffset? SinceUtc);
sealed record SensorPresenceEvent(string Kind,DateTimeOffset AtUtc,DateTimeOffset FromUtc);
sealed record SensorPresenceReading(string Key,string Status,DateTimeOffset? Utc,double? Minutes,
    SensorPresenceEvent[] Events);

readonly record struct SensorIdentity(string Model,string? Id,string? Channel)
{
    public static SensorIdentity? FromKey(string? key)
    {
        if(key is not {Length:>0 and <=2048})return null;
        try
        {
            using var json=JsonDocument.Parse(key);
            var fields=json.RootElement;
            if(fields.ValueKind!=JsonValueKind.Array||fields.GetArrayLength()!=3||
                fields[0].ValueKind!=JsonValueKind.String||
                !ValidPart(fields[1].ValueKind)||!ValidPart(fields[2].ValueKind))return null;
            var model=fields[0].GetString();
            if(model is not {Length:>0 and <=128})return null;
            return new SensorIdentity(model,Part(fields[1]),Part(fields[2]));
        }
        catch(JsonException){return null;}
    }

    public static SensorIdentity? FromRow(Dictionary<string,JsonElement> row)
    {
        if(!row.TryGetValue("model",out var model)||model.ValueKind!=JsonValueKind.String||
            model.GetString() is not {Length:>0 and <=128} name)return null;
        return new SensorIdentity(name,Part(row.GetValueOrDefault("id")),Part(row.GetValueOrDefault("channel")));
    }

    static bool ValidPart(JsonValueKind kind)=>kind is JsonValueKind.Null or JsonValueKind.String or
        JsonValueKind.Number or JsonValueKind.True or JsonValueKind.False;

    static string? Part(JsonElement value)=>value.ValueKind switch
    {
        JsonValueKind.String=>"s:"+value.GetString(),
        JsonValueKind.Number=>value.TryGetDouble(out var number)&&double.IsFinite(number)?
            "n:"+(number==0?0:number).ToString("R",CultureInfo.InvariantCulture):null,
        JsonValueKind.True=>"b:true",
        JsonValueKind.False=>"b:false",
        _=>null
    };
}

static class SensorPresence
{
    const int recentEventLimit=120;

    public static SensorPresenceReading Project(SensorPresenceRule rule,SortedSet<DateTimeOffset>? stamps,DateTimeOffset now)
    {
        if(stamps is null||stamps.Count==0)return new(rule.Key,"missing",null,null,[]);
        var received=stamps.GetViewBetween(DateTimeOffset.MinValue,now);
        if(received.Count==0)return new(rule.Key,"future",stamps.Min,null,[]);
        var latest=received.Max;
        if(rule.SinceUtc>now)return new(rule.Key,"recent",latest,(now-latest).TotalMinutes,[]);

        var events=new Queue<SensorPresenceEvent>(recentEventLimit);
        var late=TimeSpan.FromMinutes(rule.Minutes);
        var absent=TimeSpan.FromMinutes(rule.AbsentMinutes);
        void Add(string kind,DateTimeOffset utc,DateTimeOffset anchor)
        {
            if(events.Count>=recentEventLimit)events.Dequeue();
            events.Enqueue(new SensorPresenceEvent(kind,utc,anchor));
        }
        string CheckGap(DateTimeOffset anchor,DateTimeOffset end,bool returned)
        {
            var age=end-anchor;
            if(age<late)return "recent";
            Add("late",anchor+late,anchor);
            if(age>=absent)Add("absent",anchor+absent,anchor);
            if(returned)Add("returned",end,anchor);
            return age>=absent?"absent":"late";
        }

        var since=rule.SinceUtc??received.Min;
        var prior=received.GetViewBetween(DateTimeOffset.MinValue,since);
        // An existing receipt establishes the baseline when the monitor is enabled.
        DateTimeOffset? anchor=prior.Count>0?since:null;
        foreach(var stamp in received.GetViewBetween(since,now))
        {
            if(anchor.HasValue&&stamp>anchor.Value)CheckGap(anchor.Value,stamp,true);
            anchor=stamp;
        }
        var status=CheckGap(anchor??latest,now,false);
        return new(rule.Key,status,latest,(now-latest).TotalMinutes,events.ToArray());
    }
}
