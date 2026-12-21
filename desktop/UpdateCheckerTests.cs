using System;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;

internal static class UpdateCheckerTests {
    private static int assertions;
    private static void Assert(bool condition, string message) {
        assertions++;
        if (!condition) throw new Exception(message);
    }
    private static string Release(string version) {
        return "{\"tag_name\":\"v" + version + "\",\"draft\":false,\"prerelease\":false,\"assets\":[" +
            "{\"name\":\"score-studio-desktop-v" + version + "-windows-x64.zip\",\"state\":\"uploaded\",\"size\":123}]}";
    }
    private static void Invalid(string data) {
        try { UpdateChecker.Parse(data, AppVersion.Current); }
        catch (InvalidDataException) { assertions++; return; }
        throw new Exception("Invalid release was accepted: " + data);
    }
    private sealed class Reply : HttpMessageHandler {
        internal HttpStatusCode Status = HttpStatusCode.OK;
        private static string NextRelease() {
            var current = Version.Parse(AppVersion.Current);
            return Release(new Version(current.Major, current.Minor, current.Build + 1).ToString(3));
        }
        internal string Json = NextRelease();
        internal bool NetworkError, Timeout;
        internal TaskCompletionSource<bool> Gate;
        internal int Calls;
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellation) {
            Calls++;
            Assert(request.RequestUri.AbsoluteUri == UpdateChecker.LatestEndpoint, "Unexpected update destination");
            Assert(request.Method == HttpMethod.Get, "Update request must be read-only");
            Assert(request.Headers.Authorization == null, "Public checks must not include credentials");
            Assert(request.Headers.UserAgent.ToString().Contains(AppVersion.Current), "Missing current version");
            if (NetworkError) throw new HttpRequestException("private runtime detail");
            if (Timeout) throw new TaskCanceledException();
            if (Gate != null) {
                using (cancellation.Register(() => Gate.TrySetCanceled()))
                    await Gate.Task;
            }
            return new HttpResponseMessage(Status) { Content = new StringContent(Json) };
        }
    }
    private static async Task Error(Reply handler, string expected) {
        try { await UpdateChecker.CheckAsync(AppVersion.Current, CancellationToken.None, handler); }
        catch (InvalidDataException e) { Assert(e.Message.Contains(expected), "Wrong update error: " + e.Message); return; }
        throw new Exception("Expected an update error");
    }
    private static async Task Run() {
        var same = UpdateChecker.Parse(Release(AppVersion.Current), AppVersion.Current);
        Assert(!same.Available, "Current version must not trigger update");
        Assert(UpdateChecker.Parse(Release("0.10.0"), "0.9.0").Available, "Compare numeric versions");
        Assert(!UpdateChecker.Parse(Release("0.4.0"), AppVersion.Current).Available, "Never suggest downgrades");
        var update = UpdateChecker.Parse(Release("1.0.0"), AppVersion.Current);
        Assert(update.ReleaseUrl == "https://github.com/Inella12138/score-studio/releases/tag/v1.0.0", "Unexpected release link");
        var untrustedLink = Release("1.0.0").Replace("\"assets\":", "\"html_url\":\"https://evil.example/\",\"assets\":");
        Assert(UpdateChecker.Parse(untrustedLink, AppVersion.Current).ReleaseUrl == update.ReleaseUrl, "Untrusted release URL used");
        var bareTag = Release("1.0.0").Replace("\"tag_name\":\"v1.0.0\"", "\"tag_name\":\"1.0.0\"");
        Assert(UpdateChecker.Parse(bareTag, AppVersion.Current).ReleaseUrl.EndsWith("/tag/1.0.0"), "Preserve the validated original release tag");
        Invalid("null"); Invalid("{}"); Invalid("not json");
        Invalid(Release("0.6.0").Replace("\"draft\":false", "\"draft\":true"));
        Invalid(Release("0.6.0").Replace("\"prerelease\":false", "\"prerelease\":true"));
        Invalid(Release("0.6.0").Replace("\"assets\":[", "\"assets\":null,\"ignored\":["));
        Invalid(Release("0.6.0").Replace("uploaded", "new"));
        Invalid(Release("0.6.0").Replace("\"size\":123", "\"size\":0"));
        Invalid(Release("0.6.0").Replace("windows-x64.zip", "linux.zip"));
        Invalid(Release("0.6.0-beta.1"));
        Invalid(Release("999999999999999.0.0"));
        Invalid(Release("0.06.0"));
        using (var handler = new Reply()) {
            Assert((await UpdateChecker.CheckAsync(AppVersion.Current, CancellationToken.None, handler)).Available, "HTTP version check failed");
            Assert(handler.Calls == 1, "A check should issue one request");
            Assert((ServicePointManager.SecurityProtocol & SecurityProtocolType.Tls12) != 0, "GitHub checks require TLS 1.2 support");
        }
        using (var handler = new Reply { NetworkError = true }) await Error(handler, "无法连接");
        using (var handler = new Reply { Timeout = true }) await Error(handler, "超时");
        using (var handler = new Reply { Status = HttpStatusCode.Forbidden }) await Error(handler, "限制");
        using (var handler = new Reply { Status = (HttpStatusCode)429 }) await Error(handler, "限制");
        using (var handler = new Reply { Status = HttpStatusCode.NotFound }) await Error(handler, "暂未找到");
        using (var handler = new Reply { Status = HttpStatusCode.InternalServerError }) await Error(handler, "暂不可用");
        using (var handler = new Reply { Json = new string(' ', 1024 * 1024 + 1) }) await Error(handler, "无法连接");
        using (var handler = new Reply { Gate = new TaskCompletionSource<bool>() })
        using (var cancellation = new CancellationTokenSource()) {
            var check = UpdateChecker.CheckAsync(AppVersion.Current, cancellation.Token, handler);
            Assert(!check.IsCompleted, "Pending update must not block the caller");
            cancellation.Cancel();
            try { await check; throw new Exception("Expected cancellation"); }
            catch (OperationCanceledException) { assertions++; }
        }
        // Verify a slow startup check does not prevent UI work or retry after completion.
        using (var handler = new Reply { Gate = new TaskCompletionSource<bool>() }) {
            var check = UpdateChecker.CheckAsync(AppVersion.Current, CancellationToken.None, handler);
            bool otherWorkCompleted = false;
            await Task.Run(() => otherWorkCompleted = true);
            Assert(otherWorkCompleted && !check.IsCompleted, "Background check blocked other work");
            handler.Gate.SetResult(true);
            Assert((await check).Available, "Delayed release result missing");
        }
    }
    private static int Main(string[] args) {
        try {
            if (args.Length == 1 && args[0] == "--live") {
                var result = UpdateChecker.CheckAsync(AppVersion.Current, CancellationToken.None).GetAwaiter().GetResult();
                Console.WriteLine("Current: " + AppVersion.Current + "; latest: " + result.Version + "; update: " + result.Available);
                return 0;
            }
            Run().GetAwaiter().GetResult(); Console.WriteLine("Update checks passed: " + assertions); return 0;
        }
        catch (Exception e) { Console.Error.WriteLine(e); return 1; }
    }
}
