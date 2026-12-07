using System;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

internal sealed class AppUpdate {
    internal string Version;
    internal string ReleaseUrl;
    internal bool Available;
}

internal static class UpdateChecker {
    internal const string LatestEndpoint = "https://api.github.com/repos/Inella12138/score-studio/releases/latest";
    [DataContract] private sealed class Release {
        [DataMember(Name = "tag_name", IsRequired = true)] public string Tag;
        [DataMember(Name = "draft", IsRequired = true)] public bool Draft;
        [DataMember(Name = "prerelease", IsRequired = true)] public bool Prerelease;
        [DataMember(Name = "assets", IsRequired = true)] public Asset[] Assets;
    }
    [DataContract] private sealed class Asset {
        [DataMember(Name = "name")] public string Name;
        [DataMember(Name = "state")] public string State;
        [DataMember(Name = "size")] public long Size;
    }
    private static Version ParseVersion(string value) {
        if (value == null || !Regex.IsMatch(value, @"\Av?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)\z"))
            throw new InvalidDataException("版本信息格式不支持，请稍后重试。");
        Version version;
        if (!Version.TryParse(value.TrimStart('v'), out version))
            throw new InvalidDataException("版本信息格式不支持，请稍后重试。");
        return version;
    }
    internal static AppUpdate Parse(string json, string current) {
        var currentVersion = ParseVersion(current);
        Release release;
        try {
            using (var stream = new MemoryStream(System.Text.Encoding.UTF8.GetBytes(json)))
                release = (Release)new DataContractJsonSerializer(typeof(Release)).ReadObject(stream);
        } catch (Exception e) {
            if (!(e is SerializationException) && !(e is System.Xml.XmlException) && !(e is ArgumentException)) throw;
            throw new InvalidDataException("更新信息无法读取，请稍后重试。");
        }
        if (release == null || release.Draft || release.Prerelease)
            throw new InvalidDataException("暂未获取到正式版更新，请稍后重试。");
        var latest = ParseVersion(release.Tag);
        string version = latest.ToString(3);
        string assetName = "score-studio-desktop-v" + version + "-windows-x64.zip";
        if (release.Assets == null || !Array.Exists(release.Assets, a =>
                a != null && a.Name == assetName && a.State == "uploaded" && a.Size > 0))
            throw new InvalidDataException("新版安装包尚未就绪，请稍后重试。");
        return new AppUpdate {
            Version = version, Available = latest > currentVersion,
            // Use our known repository instead of trusting a URL from release metadata.
            ReleaseUrl = "https://github.com/Inella12138/score-studio/releases/tag/" + release.Tag
        };
    }
    internal static async Task<AppUpdate> CheckAsync(string current, CancellationToken cancellation, HttpMessageHandler handler = null) {
        // The launcher is compiled with the in-box Framework compiler, whose legacy
        // networking defaults can otherwise negotiate protocols GitHub no longer accepts.
        ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
        using (var client = handler == null ? new HttpClient() : new HttpClient(handler, false)) {
            client.Timeout = TimeSpan.FromSeconds(15);
            client.MaxResponseContentBufferSize = 1024 * 1024;
            client.DefaultRequestHeaders.UserAgent.ParseAdd("Score-Studio/" + current);
            client.DefaultRequestHeaders.Accept.ParseAdd("application/vnd.github+json");
            client.DefaultRequestHeaders.Add("X-GitHub-Api-Version", "2022-11-28");
            try {
                using (var response = await client.GetAsync(LatestEndpoint, cancellation).ConfigureAwait(false)) {
                    if (response.StatusCode == HttpStatusCode.Forbidden || (int)response.StatusCode == 429)
                        throw new InvalidDataException("GitHub 暂时限制更新查询，请稍后再检查。");
                    if (response.StatusCode == HttpStatusCode.NotFound)
                        throw new InvalidDataException("暂未找到正式发行版，请稍后再检查。");
                    if (!response.IsSuccessStatusCode)
                        throw new InvalidDataException("更新服务暂不可用，请稍后重试。");
                    return Parse(await response.Content.ReadAsStringAsync().ConfigureAwait(false), current);
                }
            } catch (OperationCanceledException) {
                if (cancellation.IsCancellationRequested) throw;
                throw new InvalidDataException("检查更新超时，可稍后重试；不影响使用曲库。");
            } catch (HttpRequestException) {
                throw new InvalidDataException("无法连接更新服务，请检查网络后重试；不影响使用曲库。");
            }
        }
    }
}
