using System.Globalization;
using System.Text.RegularExpressions;

sealed record HackRfObservation(DateTimeOffset ObservedUtc,long HostBytesRead,uint Overruns,uint LongestBytes,string Kind);
sealed record HackRfRxStats(uint Overruns,uint LongestBytes,long? BufferFreeBytes,DateTimeOffset ObservedUtc,
    HackRfObservation[] Observations,long OmittedObservations,bool PositionKnown=false,bool CounterDiscontinuous=false);

sealed class HackRfStreamDiagnostics
{
    static readonly Regex Report=new(@"(?:^|, )(?:(?<free>-?\d+) bytes free in buffer, )?(?<count>\d+) overruns, longest (?<longest>\d+) bytes$",
        RegexOptions.CultureInvariant|RegexOptions.Compiled);
    readonly Dictionary<Guid,HackRfRxStats> reports=new();

    public void Begin(Guid id){lock(reports)reports.Remove(id);}
    public void Record(Guid id,string line,long hostBytesRead)
    {
        var match=Report.Match(line.TrimEnd());
        if(!match.Success||!uint.TryParse(match.Groups["count"].Value,NumberStyles.None,CultureInfo.InvariantCulture,out var count)||
            !uint.TryParse(match.Groups["longest"].Value,NumberStyles.None,CultureInfo.InvariantCulture,out var longest))return;
        long? free=long.TryParse(match.Groups["free"].Value,NumberStyles.AllowLeadingSign,CultureInfo.InvariantCulture,out var bytes)?bytes:null;
        lock(reports)
        {
            if(reports.Count>=16&&!reports.ContainsKey(id))
                reports.Remove(reports.MinBy(entry=>entry.Value.ObservedUtc).Key);
            reports.TryGetValue(id,out var previous);
            var now=DateTimeOffset.UtcNow;
            var history=previous?.Observations??Array.Empty<HackRfObservation>();
            var omitted=previous?.OmittedObservations??0;
            if(previous==null||count!=previous.Overruns||longest!=previous.LongestBytes){
                var kind=previous==null?"initial":count<previous.Overruns?"decrease":
                    count>previous.Overruns?"increase":"longestChanged";
                if(history.Length==256){history=history[1..];omitted++;}
                history=[..history,new HackRfObservation(now,hostBytesRead,count,longest,kind)];
            }
            // A later reset must not erase evidence of losses, even after history rolls over.
            var discontinuous=(count==0)!=(longest==0) || previous is not null &&
                (previous.CounterDiscontinuous || count<previous.Overruns || longest<previous.LongestBytes);
            reports[id]=new HackRfRxStats(count,longest,free??previous?.BufferFreeBytes,now,history,omitted,
                CounterDiscontinuous:discontinuous);
        }
    }

    public HackRfRxStats? Read(Guid id)
    {
        lock(reports)return reports.GetValueOrDefault(id);
    }
}
