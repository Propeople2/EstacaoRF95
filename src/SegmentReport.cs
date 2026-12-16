using System.Text.Json;

static class SegmentReport
{
    public static async Task Publish<T>(string destination,T report,JsonSerializerOptions options,CancellationToken cancel)
    {
        cancel.ThrowIfCancellationRequested();
        Directory.CreateDirectory(Path.GetDirectoryName(destination)!);
        string pending=destination+"."+Guid.NewGuid().ToString("N")+".new";
        bool owned=false;
        try
        {
            await using(var file=new FileStream(pending,FileMode.CreateNew,FileAccess.Write,FileShare.None))
            {
                owned=true;
                await JsonSerializer.SerializeAsync(file,report,options,cancel);
                file.Flush(flushToDisk:true);
            }
            cancel.ThrowIfCancellationRequested();
            File.Move(pending,destination,overwrite:false);
            owned=false;
        }
        finally
        {
            if(owned)File.Delete(pending);
        }
    }
}
